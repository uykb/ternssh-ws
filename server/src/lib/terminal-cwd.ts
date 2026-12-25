const OSC7_REGEX =
  /\x1b\]7;file:\/\/[^/\s]*(\/[^\x07\x1b]*)(?:\x07|\x1b\\)/g;

export function extractAndStripOsc7(
  data: string,
): { output: string; cwd: string | null } {
  let cwd: string | null = null;

  const output = data.replace(OSC7_REGEX, (_match, path: string) => {
    if (!path) return "";
    try {
      cwd = decodeURIComponent(path);
    } catch {
      cwd = path;
    }
    return "";
  });

  return { output, cwd };
}
