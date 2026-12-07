import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import { Socket } from 'net';
import * as os from 'os';
import * as path from 'path';
import ipc, { IPC } from 'node-ipc';
import {
  CheckMode,
  CheckRequest,
  CheckResponse,
  ErrorPayload,
  ReadyPayload,
} from './protocol';

export interface DaemonClientOptions {
  binaryPath: string;
  socketPath?: string;
  requestTimeoutMs?: number;
  onLog?: (message: string) => void;
  onReady?: (payload: ReadyPayload) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

interface PendingRequest {
  resolve: (response: CheckResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Manages a `node-ipc` Unix socket server and spawns the native Swift AppKit
 * `SpellCheckerDaemon` child process to service NSSpellChecker requests.
 */
export class SpellCheckerDaemonClient {
  private readonly binaryPath: string;
  private readonly socketPath: string;
  private readonly requestTimeoutMs: number;
  private readonly onLog: (message: string) => void;
  private readonly onReadyCallback?: (payload: ReadyPayload) => void;
  private readonly onExitCallback?: (code: number | null, signal: NodeJS.Signals | null) => void;

  private ipcInstance: IPC | null = null;
  private childProcess: ChildProcess | null = null;
  private clientSocket: Socket | null = null;
  private startPromise: Promise<ReadyPayload> | null = null;
  private readyPayload: ReadyPayload | null = null;
  private requestCounter = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private disposed = false;

  constructor(options: DaemonClientOptions) {
    this.binaryPath = options.binaryPath;
    this.socketPath =
      options.socketPath ??
      path.join(
        process.platform === 'win32' ? os.tmpdir() : '/tmp',
        `app.tabcomplete-${process.pid}-${Date.now()}.sock`
      );
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.onLog = options.onLog ?? (() => {});
    this.onReadyCallback = options.onReady;
    this.onExitCallback = options.onExit;
  }

  public get isReady(): boolean {
    return this.readyPayload !== null && this.clientSocket !== null;
  }

  public get socketFilePath(): string {
    return this.socketPath;
  }

  public async start(): Promise<ReadyPayload> {
    if (this.readyPayload && this.clientSocket) {
      return this.readyPayload;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    if (this.disposed) {
      throw new Error('SpellCheckerDaemonClient has been disposed');
    }
    if (!fs.existsSync(this.binaryPath)) {
      throw new Error(`Swift AppKit daemon binary not found at: ${this.binaryPath}`);
    }

    this.startPromise = this.launchServerAndDaemon();
    try {
      return await this.startPromise;
    } catch (err) {
      this.startPromise = null;
      throw err;
    }
  }

  private launchServerAndDaemon(): Promise<ReadyPayload> {
    return new Promise<ReadyPayload>((resolve, reject) => {
      let settled = false;
      const instance = new ipc.IPC();
      instance.config.silent = true;
      instance.config.unlink = true;
      instance.config.id = `tabcomplete-${process.pid}`;
      this.ipcInstance = instance;

      const startupTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for Swift AppKit daemon to connect over node-ipc'));
          void this.stop();
        }
      }, this.requestTimeoutMs);

      const failStartup = (err: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          reject(err);
        }
      };

      instance.serve(this.socketPath, () => {
        const server = instance.server;
        if (!server) {
          failStartup(new Error('Failed to initialize node-ipc server'));
          return;
        }

        server.on('error', (err: Error) => {
          this.onLog(`node-ipc server error: ${err.message}`);
          failStartup(err);
        });

        server.on('ready', (data: ReadyPayload, socket: Socket) => {
          this.clientSocket = socket;
          this.readyPayload = data;
          this.onLog(
            `Swift AppKit daemon connected (pid=${data.pid}, languages=${data.availableLanguages.length})`
          );
          if (!settled) {
            settled = true;
            clearTimeout(startupTimer);
            resolve(data);
          }
          this.onReadyCallback?.(data);
        });

        server.on('result', (data: CheckResponse) => {
          const entry = this.pending.get(data.requestId);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(data.requestId);
            entry.resolve(data);
          }
        });

        server.on('error', (data: ErrorPayload) => {
          if (data && typeof data === 'object' && 'message' in data) {
            this.onLog(`Daemon error: ${data.message}`);
            if (data.requestId) {
              const entry = this.pending.get(data.requestId);
              if (entry) {
                clearTimeout(entry.timer);
                this.pending.delete(data.requestId);
                entry.reject(new Error(data.message));
              }
            }
          }
        });

        server.on('socket.disconnected', () => {
          this.onLog('Swift AppKit daemon disconnected from node-ipc socket');
          this.clientSocket = null;
          this.readyPayload = null;
          this.rejectAllPending(new Error('AppKit daemon disconnected'));
        });

        this.onLog(`node-ipc server listening at ${this.socketPath}; spawning ${this.binaryPath}`);
        const child = spawn(this.binaryPath, ['--socket', this.socketPath], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.childProcess = child;

        child.stdout?.on('data', (chunk: Buffer) => {
          this.onLog(`[daemon stdout] ${chunk.toString('utf8').trimEnd()}`);
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          this.onLog(`[daemon stderr] ${chunk.toString('utf8').trimEnd()}`);
        });

        child.on('error', (err: Error) => {
          this.onLog(`Failed to spawn Swift AppKit daemon: ${err.message}`);
          failStartup(err);
        });

        child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
          this.onLog(`Swift AppKit daemon exited (code=${code}, signal=${signal})`);
          this.childProcess = null;
          this.clientSocket = null;
          this.readyPayload = null;
          this.startPromise = null;
          this.rejectAllPending(
            new Error(`Swift AppKit daemon exited unexpectedly (code=${code}, signal=${signal})`)
          );
          failStartup(new Error(`Swift AppKit daemon exited before ready (code=${code})`));
          this.onExitCallback?.(code, signal);
        });
      });

      if (instance.server) {
        instance.server.start();
      }
    });
  }

  public async checkText(
    text: string,
    options?: {
      mode?: CheckMode;
      language?: string;
      cursorOffset?: number;
    }
  ): Promise<CheckResponse> {
    await this.start();

    const server = this.ipcInstance?.server;
    const socket = this.clientSocket;
    if (!server || !socket) {
      throw new Error('node-ipc connection to Swift AppKit daemon is not active');
    }

    const requestId = `req-${++this.requestCounter}`;
    const payload: CheckRequest = {
      requestId,
      text,
      mode: options?.mode ?? 'all',
      language: options?.language,
      cursorOffset: options?.cursorOffset,
    };

    return new Promise<CheckResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`NSSpellChecker request ${requestId} timed out`));
      }, this.requestTimeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });
      server.emit(socket, 'check', payload);
    });
  }

  public async stop(): Promise<void> {
    this.rejectAllPending(new Error('Daemon stopping'));

    const server = this.ipcInstance?.server;
    if (server && this.clientSocket) {
      try {
        server.emit(this.clientSocket, 'shutdown', {});
      } catch {
        // Ignore emit error during shutdown
      }
    }

    if (this.childProcess) {
      const child = this.childProcess;
      this.childProcess = null;
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 1000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    if (server) {
      try {
        server.stop();
      } catch {
        // Ignore
      }
    }
    this.ipcInstance = null;
    this.clientSocket = null;
    this.readyPayload = null;
    this.startPromise = null;

    try {
      if (fs.existsSync(this.socketPath)) {
        fs.unlinkSync(this.socketPath);
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    await this.stop();
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }
}

/**
 * Resolves the native Swift AppKit daemon executable path from user settings or
 * standard SwiftPM build locations relative to the VS Code extension root.
 */
export function resolveDaemonBinaryPath(
  extensionPath: string,
  configuredPath?: string
): string {
  const trimmed = configuredPath?.trim();
  if (trimmed) {
    return trimmed;
  }

  const candidates = [
    path.resolve(extensionPath, '..', 'app', '.build', 'release', 'SpellCheckerDaemon'),
    path.resolve(extensionPath, '..', 'app', '.build', 'debug', 'SpellCheckerDaemon'),
    path.resolve(extensionPath, '..', 'app', '.build', 'arm64-apple-macosx', 'release', 'SpellCheckerDaemon'),
    path.resolve(extensionPath, '..', 'app', '.build', 'arm64-apple-macosx', 'debug', 'SpellCheckerDaemon'),
    path.resolve(extensionPath, 'bin', 'SpellCheckerDaemon'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[1];
}
