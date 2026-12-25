type TerminalCommandFn = (command: string) => boolean;

const runners = new Map<string, TerminalCommandFn>();
const stagers = new Map<string, TerminalCommandFn>();

export function registerTerminalRunner(
  sessionId: string,
  run: TerminalCommandFn,
): () => void {
  runners.set(sessionId, run);
  return () => {
    if (runners.get(sessionId) === run) {
      runners.delete(sessionId);
    }
  };
}

export function runTerminalCommand(
  sessionId: string,
  command: string,
): boolean {
  return runners.get(sessionId)?.(command) ?? false;
}

export function registerTerminalStager(
  sessionId: string,
  stage: TerminalCommandFn,
): () => void {
  stagers.set(sessionId, stage);
  return () => {
    if (stagers.get(sessionId) === stage) {
      stagers.delete(sessionId);
    }
  };
}

export function stageTerminalCommand(
  sessionId: string,
  command: string,
): boolean {
  return stagers.get(sessionId)?.(command) ?? false;
}
