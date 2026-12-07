import * as vscode from 'vscode';
import {
  resolveDaemonBinaryPath,
  SpellCheckerDaemonClient,
} from './daemonClient';
import { CheckResponse, MisspellingInfo } from './protocol';

const DIAGNOSTIC_SOURCE = 'NSSpellChecker';

interface CachedMisspelling {
  range: vscode.Range;
  info: MisspellingInfo;
}

class SpellCheckCodeActionProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
  ];

  constructor(
    private readonly cache: Map<string, CachedMisspelling[]>
  ) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const relevantDiagnostics = context.diagnostics.filter(
      (d) => d.source === DIAGNOSTIC_SOURCE
    );
    if (relevantDiagnostics.length === 0) {
      return [];
    }

    const cached = this.cache.get(document.uri.toString()) ?? [];
    const actions: vscode.CodeAction[] = [];

    for (const diagnostic of relevantDiagnostics) {
      const match = cached.find((item) => item.range.isEqual(diagnostic.range));
      if (!match) {
        continue;
      }

      const suggestions = uniqueSuggestions(match.info);
      for (let i = 0; i < suggestions.length; i++) {
        const replacement = suggestions[i];
        const title =
          i === 0 && match.info.correction === replacement
            ? `Correct "${match.info.word}" to "${replacement}"`
            : `Replace "${match.info.word}" with "${replacement}"`;

        const action = new vscode.CodeAction(
          title,
          vscode.CodeActionKind.QuickFix
        );
        action.diagnostics = [diagnostic];
        action.isPreferred = i === 0 && match.info.correction === replacement;

        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, diagnostic.range, replacement);
        action.edit = edit;
        actions.push(action);
      }
    }

    return actions;
  }
}

function uniqueSuggestions(info: MisspellingInfo): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  if (info.correction) {
    seen.add(info.correction);
    result.push(info.correction);
  }
  for (const guess of info.guesses) {
    if (!seen.has(guess)) {
      seen.add(guess);
      result.push(guess);
    }
  }
  return result;
}

let activeClient: SpellCheckerDaemonClient | undefined;

export async function activate(
  context: vscode.ExtensionContext
): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel(DIAGNOSTIC_SOURCE);
  const diagnostics =
    vscode.languages.createDiagnosticCollection('nsspellchecker');
  const suggestionCache = new Map<string, CachedMisspelling[]>();

  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  statusBar.command = 'tabcomplete.checkDocument';
  statusBar.text = '$(beaker) NSSpellChecker: Starting';
  statusBar.tooltip = 'Click to spell-check the active document via Swift AppKit';
  statusBar.show();

  const createClient = (): SpellCheckerDaemonClient => {
    const config = vscode.workspace.getConfiguration('tabcomplete');
    const configuredPath = config.get<string>('daemonPath', '');
    const binaryPath = resolveDaemonBinaryPath(
      context.extensionPath,
      configuredPath
    );

    return new SpellCheckerDaemonClient({
      binaryPath,
      onLog: (msg) => outputChannel.appendLine(`[${new Date().toISOString()}] ${msg}`),
      onReady: (payload) => {
        statusBar.text = '$(check) NSSpellChecker';
        statusBar.tooltip = `Swift AppKit daemon running (PID ${payload.pid}). Click to check document.`;
      },
      onExit: (code) => {
        statusBar.text = '$(warning) NSSpellChecker: Stopped';
        statusBar.tooltip = `Daemon exited (code ${code}). Run "NSSpellChecker: Restart Daemon".`;
      },
    });
  };

  const getLanguage = (): string | undefined => {
    const lang = vscode.workspace
      .getConfiguration('tabcomplete')
      .get<string>('language', '')
      .trim();
    return lang.length > 0 ? lang : undefined;
  };

  const ensureClient = async (): Promise<SpellCheckerDaemonClient> => {
    if (!activeClient) {
      activeClient = createClient();
    }
    await activeClient.start();
    return activeClient;
  };

  // Start the native Swift AppKit daemon process automatically.
  activeClient = createClient();
  void activeClient.start().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`Initial daemon startup failed: ${message}`);
    statusBar.text = '$(error) NSSpellChecker: Offline';
  });

  const codeActionDisposable = vscode.languages.registerCodeActionsProvider(
    { scheme: '*' },
    new SpellCheckCodeActionProvider(suggestionCache),
    { providedCodeActionKinds: SpellCheckCodeActionProvider.providedCodeActionKinds }
  );

  const checkSpellingCmd = vscode.commands.registerCommand(
    'tabcomplete.checkSpelling',
    async () => {
      try {
        const client = await ensureClient();
        const editor = vscode.window.activeTextEditor;
        let targetText: string | undefined;
        let targetRange: vscode.Range | undefined;
        let baseOffset = 0;

        if (editor) {
          const doc = editor.document;
          if (!editor.selection.isEmpty) {
            targetRange = editor.selection;
            targetText = doc.getText(targetRange);
            baseOffset = doc.offsetAt(targetRange.start);
          } else {
            const wordRange = doc.getWordRangeAtPosition(editor.selection.active);
            if (wordRange) {
              targetRange = wordRange;
              targetText = doc.getText(wordRange);
              baseOffset = doc.offsetAt(wordRange.start);
            }
          }
        }

        const fromInputBox = targetText === undefined;
        if (targetText === undefined) {
          targetText = await vscode.window.showInputBox({
            prompt: 'Enter text to check with NSSpellChecker',
            placeHolder: 'e.g. Helo wrld',
          });
        }

        if (!targetText) {
          return;
        }

        const response: CheckResponse = await client.checkText(targetText, {
          mode: 'spell',
          language: getLanguage(),
        });
        outputChannel.appendLine(
          `[checkSpelling] result: ${JSON.stringify(response)}`
        );

        if (response.misspellings.length === 0) {
          void vscode.window.showInformationMessage(
            `NSSpellChecker (${response.language}): No misspellings found.`
          );
          return;
        }

        if (response.misspellings.length === 1) {
          const first = response.misspellings[0];
          const suggestions = uniqueSuggestions(first);
          if (suggestions.length === 0) {
            void vscode.window.showWarningMessage(
              `NSSpellChecker: "${first.word}" is misspelled (no suggestions).`
            );
            return;
          }

          const picked = await vscode.window.showQuickPick(suggestions, {
            placeHolder: `Suggestions for "${first.word}" (language: ${response.language})`,
          });

          if (picked && editor && !fromInputBox) {
            const replaceRange = new vscode.Range(
              editor.document.positionAt(baseOffset + first.location),
              editor.document.positionAt(baseOffset + first.location + first.length)
            );
            await editor.edit((editBuilder) => {
              editBuilder.replace(replaceRange, picked);
            });
          } else if (picked) {
            void vscode.window.showInformationMessage(
              `NSSpellChecker suggestion: "${first.word}" -> "${picked}"`
            );
          }
          return;
        }

        const summaryItems = response.misspellings.map((m) => ({
          label: m.word,
          description: uniqueSuggestions(m).slice(0, 5).join(', ') || '(no guesses)',
          misspelling: m,
        }));

        const chosen = await vscode.window.showQuickPick(summaryItems, {
          placeHolder: `Found ${response.misspellings.length} misspelled words`,
        });

        if (chosen && editor && !fromInputBox) {
          const suggestions = uniqueSuggestions(chosen.misspelling);
          if (suggestions.length > 0) {
            const picked = await vscode.window.showQuickPick(suggestions, {
              placeHolder: `Replace "${chosen.misspelling.word}" with:`,
            });
            if (picked) {
              const replaceRange = new vscode.Range(
                editor.document.positionAt(
                  baseOffset + chosen.misspelling.location
                ),
                editor.document.positionAt(
                  baseOffset +
                    chosen.misspelling.location +
                    chosen.misspelling.length
                )
              );
              await editor.edit((editBuilder) => {
                editBuilder.replace(replaceRange, picked);
              });
            }
          }
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`NSSpellChecker error: ${message}`);
      }
    }
  );

  const completeWordCmd = vscode.commands.registerCommand(
    'tabcomplete.completeWord',
    async () => {
      try {
        const client = await ensureClient();
        const editor = vscode.window.activeTextEditor;

        let text: string | undefined;
        let lineStartOffset = 0;
        let cursorOffset = 0;
        let fromInputBox = false;

        if (editor) {
          const doc = editor.document;
          const pos = editor.selection.active;
          const lineStart = new vscode.Position(pos.line, 0);
          const prefixRange = new vscode.Range(lineStart, pos);
          const linePrefix = doc.getText(prefixRange);
          if (linePrefix.trim().length > 0) {
            text = linePrefix;
            lineStartOffset = doc.offsetAt(lineStart);
            cursorOffset = linePrefix.length;
          }
        }

        if (text === undefined) {
          fromInputBox = true;
          text = await vscode.window.showInputBox({
            prompt: 'Enter partial word to complete with NSSpellChecker',
            placeHolder: 'e.g. spel',
          });
          if (!text) {
            return;
          }
          cursorOffset = text.length;
        }

        const response = await client.checkText(text, {
          mode: 'complete',
          language: getLanguage(),
          cursorOffset,
        });
        outputChannel.appendLine(
          `[completeWord] result: ${JSON.stringify(response)}`
        );

        if (response.completions.length === 0) {
          void vscode.window.showInformationMessage(
            `NSSpellChecker: No completions found.`
          );
          return;
        }

        const picked = await vscode.window.showQuickPick(response.completions, {
          placeHolder: `NSSpellChecker completions (${response.language})`,
        });

        if (
          picked &&
          editor &&
          !fromInputBox &&
          response.completionRangeLocation != null &&
          response.completionRangeLength != null
        ) {
          const startPos = editor.document.positionAt(
            lineStartOffset + response.completionRangeLocation
          );
          const endPos = editor.document.positionAt(
            lineStartOffset +
              response.completionRangeLocation +
              response.completionRangeLength
          );
          await editor.edit((editBuilder) => {
            editBuilder.replace(new vscode.Range(startPos, endPos), picked);
          });
        } else if (picked) {
          void vscode.window.showInformationMessage(
            `NSSpellChecker completion: ${picked}`
          );
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`NSSpellChecker error: ${message}`);
      }
    }
  );

  const checkDocumentCmd = vscode.commands.registerCommand(
    'tabcomplete.checkDocument',
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showInformationMessage(
          'Open a text document to check spelling with NSSpellChecker.'
        );
        return;
      }

      try {
        const client = await ensureClient();
        const doc = editor.document;
        const response = await client.checkText(doc.getText(), {
          mode: 'spell',
          language: getLanguage(),
        });

        const docDiagnostics: vscode.Diagnostic[] = [];
        const cached: CachedMisspelling[] = [];

        for (const m of response.misspellings) {
          const range = new vscode.Range(
            doc.positionAt(m.location),
            doc.positionAt(m.location + m.length)
          );
          const suggestions = uniqueSuggestions(m);
          const hint =
            suggestions.length > 0
              ? ` (suggestions: ${suggestions.slice(0, 4).join(', ')})`
              : '';
          const diag = new vscode.Diagnostic(
            range,
            `Misspelled word "${m.word}"${hint}`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = DIAGNOSTIC_SOURCE;
          docDiagnostics.push(diag);
          cached.push({ range, info: m });
        }

        suggestionCache.set(doc.uri.toString(), cached);
        diagnostics.set(doc.uri, docDiagnostics);

        void vscode.window.showInformationMessage(
          `NSSpellChecker (${response.language}): Found ${docDiagnostics.length} misspelling(s).`
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`NSSpellChecker error: ${message}`);
      }
    }
  );

  const restartDaemonCmd = vscode.commands.registerCommand(
    'tabcomplete.restartDaemon',
    async () => {
      try {
        statusBar.text = '$(sync~spin) NSSpellChecker: Restarting';
        if (activeClient) {
          await activeClient.dispose();
        }
        activeClient = createClient();
        const ready = await activeClient.start();
        void vscode.window.showInformationMessage(
          `Swift AppKit NSSpellChecker daemon restarted (PID ${ready.pid}).`
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        statusBar.text = '$(error) NSSpellChecker: Offline';
        void vscode.window.showErrorMessage(
          `Failed to restart NSSpellChecker daemon: ${message}`
        );
      }
    }
  );

  context.subscriptions.push(
    outputChannel,
    diagnostics,
    statusBar,
    codeActionDisposable,
    checkSpellingCmd,
    completeWordCmd,
    checkDocumentCmd,
    restartDaemonCmd,
    {
      dispose: () => {
        void activeClient?.dispose();
        activeClient = undefined;
      },
    }
  );
}

export async function deactivate(): Promise<void> {
  if (activeClient) {
    await activeClient.dispose();
    activeClient = undefined;
  }
}
