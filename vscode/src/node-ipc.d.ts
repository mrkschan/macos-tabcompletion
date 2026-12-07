declare module 'node-ipc' {
  import { Socket } from 'net';

  export interface IPCConfig {
    appspace: string;
    socketRoot: string;
    id: string;
    encoding: BufferEncoding;
    rawBuffer: boolean;
    sync: boolean;
    unlink: boolean;
    delimiter: string;
    silent: boolean;
    logDepth: number;
    logInColor: boolean;
    logger: (...args: unknown[]) => void;
    maxConnections: number;
    retry: number;
    maxRetries: number;
    stopRetrying: boolean;
  }

  export interface IPCServer {
    path: string;
    sockets: Socket[];
    start(): void;
    stop(): void;
    emit(socket: Socket, type: string, data?: unknown): void;
    broadcast(type: string, data?: unknown): void;
    on(event: string, listener: (...args: any[]) => void): void;
  }

  export class IPC {
    readonly IPC: typeof IPC;
    config: IPCConfig;
    server: IPCServer | false;
    serve(path: string | (() => void), callback?: () => void): void;
    serve(callback?: () => void): void;
    connectTo(id: string, path?: string | (() => void), callback?: () => void): void;
    disconnect(id: string): void;
  }

  const ipc: IPC;
  export default ipc;
}
