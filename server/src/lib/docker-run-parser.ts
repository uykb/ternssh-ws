export interface DockerRunConversionResult {
  serviceName: string;
  image: string;
  composeYaml: string;
  envKeys: string[];
  warnings: string[];
}

function tokenizeCommand(raw: string): string[] {
  // Handle shell line continuations (`\` + newline)
  const normalized = raw.replace(/\\\r?\n/g, " ").trim();
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < normalized.length) {
        const next = normalized[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i++;
          continue;
        }
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < normalized.length) {
      current += normalized[i + 1];
      hasToken = true;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (inSingle || inDouble) {
    throw new Error("Unterminated quote in docker run command");
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function yamlQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(value) && value !== "true" && value !== "false" && value !== "null") {
    return value;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function sanitizeServiceName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "app";
}

function deriveServiceNameFromImage(image: string): string {
  const withoutDigest = image.split("@")[0];
  const withoutTag = withoutDigest.split(":")[0];
  const base = withoutTag.split("/").pop() ?? "app";
  return sanitizeServiceName(base);
}

const VALUE_FLAGS = new Set([
  "--name",
  "-p",
  "--publish",
  "-v",
  "--volume",
  "-e",
  "--env",
  "--env-file",
  "--restart",
  "--network",
  "--net",
  "-w",
  "--workdir",
  "-u",
  "--user",
  "--entrypoint",
  "-l",
  "--label",
  "-h",
  "--hostname",
  "-m",
  "--memory",
  "--cpus",
  "--add-host",
]);

const BOOL_FLAGS = new Set([
  "-d",
  "--detach",
  "-i",
  "--interactive",
  "-t",
  "--tty",
  "--rm",
  "--privileged",
]);

export function convertDockerRunToCompose(
  rawCommand: string,
): DockerRunConversionResult {
  const tokens = tokenizeCommand(rawCommand);
  if (tokens.length === 0) {
    throw new Error("Command is empty");
  }

  let idx = 0;
  if (tokens[idx] === "sudo") idx++;
  if (tokens[idx] !== "docker") {
    throw new Error("Command must start with 'docker run'");
  }
  idx++;
  if (tokens[idx] === "container") idx++;
  if (tokens[idx] !== "run") {
    throw new Error("Command must be 'docker run' or 'docker container run'");
  }
  idx++;

  let containerName: string | null = null;
  let restartPolicy: string | null = null;
  let workdir: string | null = null;
  let user: string | null = null;
  let entrypoint: string | null = null;
  let hostname: string | null = null;
  let memory: string | null = null;
  let cpus: string | null = null;
  let privileged = false;
  let stdinOpen = false;
  let tty = false;
  const ports: string[] = [];
  const volumes: string[] = [];
  const envList: string[] = [];
  const envKeys: string[] = [];
  const envFiles: string[] = [];
  const networks: string[] = [];
  const labels: string[] = [];
  const extraHosts: string[] = [];
  const warnings: string[] = [];

  const applyOption = (flag: string, value: string) => {
    switch (flag) {
      case "--name":
        containerName = value;
        break;
      case "-p":
      case "--publish":
        ports.push(value);
        break;
      case "-v":
      case "--volume":
        volumes.push(value);
        break;
      case "-e":
      case "--env": {
        const eq = value.indexOf("=");
        const key = eq >= 0 ? value.slice(0, eq) : value;
        if (key) envKeys.push(key);
        envList.push(value);
        break;
      }
      case "--env-file":
        envFiles.push(value);
        break;
      case "--restart":
        restartPolicy = value;
        break;
      case "--network":
      case "--net":
        networks.push(value);
        break;
      case "-w":
      case "--workdir":
        workdir = value;
        break;
      case "-u":
      case "--user":
        user = value;
        break;
      case "--entrypoint":
        entrypoint = value;
        break;
      case "-l":
      case "--label":
        labels.push(value);
        break;
      case "-h":
      case "--hostname":
        hostname = value;
        break;
      case "-m":
      case "--memory":
        memory = value;
        break;
      case "--cpus":
        cpus = value;
        break;
      case "--add-host":
        extraHosts.push(value);
        break;
      default:
        throw new Error(`Unsupported docker run flag: ${flag}`);
    }
  };

  let image: string | null = null;
  const commandArgs: string[] = [];

  while (idx < tokens.length) {
    const token = tokens[idx];
    if (token === "--") {
      idx++;
      if (idx < tokens.length) {
        image = tokens[idx++];
        commandArgs.push(...tokens.slice(idx));
      }
      break;
    }

    if (!token.startsWith("-") || token === "-") {
      image = token;
      commandArgs.push(...tokens.slice(idx + 1));
      break;
    }

    // Combined short flags like -it, -dit
    if (
      token.startsWith("-") &&
      !token.startsWith("--") &&
      token.length > 2 &&
      !token.includes("=") &&
      !/^-[pvewulmh]/.test(token)
    ) {
      for (const ch of token.slice(1)) {
        const shortFlag = `-${ch}`;
        if (!BOOL_FLAGS.has(shortFlag)) {
          throw new Error(`Unsupported docker run flag: ${shortFlag}`);
        }
        if (shortFlag === "-i") stdinOpen = true;
        if (shortFlag === "-t") tty = true;
      }
      idx++;
      continue;
    }

    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      const flag = token.slice(0, eqIdx);
      const val = token.slice(eqIdx + 1);
      if (VALUE_FLAGS.has(flag)) {
        applyOption(flag, val);
        idx++;
        continue;
      }
      if (BOOL_FLAGS.has(flag)) {
        if (flag === "--privileged") privileged = val !== "false";
        idx++;
        continue;
      }
      throw new Error(`Unsupported docker run flag: ${flag}`);
    }

    if (BOOL_FLAGS.has(token)) {
      if (token === "-i" || token === "--interactive") stdinOpen = true;
      if (token === "-t" || token === "--tty") tty = true;
      if (token === "--privileged") privileged = true;
      if (token === "--rm") {
        warnings.push("--rm has no direct equivalent in compose.yaml services");
      }
      idx++;
      continue;
    }

    if (VALUE_FLAGS.has(token)) {
      if (idx + 1 >= tokens.length) {
        throw new Error(`Missing value for flag: ${token}`);
      }
      applyOption(token, tokens[idx + 1]);
      idx += 2;
      continue;
    }

    throw new Error(`Unsupported docker run flag: ${token}`);
  }

  if (!image) {
    throw new Error("No container image found in docker run command");
  }

  const serviceName = containerName
    ? sanitizeServiceName(containerName)
    : deriveServiceNameFromImage(image);

  const lines: string[] = ["services:", `  ${serviceName}:`];
  lines.push(`    image: ${yamlQuote(image)}`);
  if (containerName) lines.push(`    container_name: ${yamlQuote(containerName)}`);
  if (restartPolicy) lines.push(`    restart: ${yamlQuote(restartPolicy)}`);
  if (hostname) lines.push(`    hostname: ${yamlQuote(hostname)}`);
  if (workdir) lines.push(`    working_dir: ${yamlQuote(workdir)}`);
  if (user) lines.push(`    user: ${yamlQuote(user)}`);
  if (entrypoint) lines.push(`    entrypoint: ${yamlQuote(entrypoint)}`);
  if (privileged) lines.push(`    privileged: true`);
  if (stdinOpen) lines.push(`    stdin_open: true`);
  if (tty) lines.push(`    tty: true`);
  if (memory) lines.push(`    mem_limit: ${yamlQuote(memory)}`);
  if (cpus) lines.push(`    cpus: ${yamlQuote(cpus)}`);

  if (ports.length > 0) {
    lines.push("    ports:");
    for (const p of ports) lines.push(`      - ${yamlQuote(p)}`);
  }
  if (envFiles.length > 0) {
    lines.push("    env_file:");
    for (const ef of envFiles) lines.push(`      - ${yamlQuote(ef)}`);
  }
  if (envList.length > 0) {
    lines.push("    environment:");
    for (const env of envList) lines.push(`      - ${yamlQuote(env)}`);
  }
  if (volumes.length > 0) {
    lines.push("    volumes:");
    for (const v of volumes) lines.push(`      - ${yamlQuote(v)}`);
  }
  if (labels.length > 0) {
    lines.push("    labels:");
    for (const lbl of labels) lines.push(`      - ${yamlQuote(lbl)}`);
  }
  if (extraHosts.length > 0) {
    lines.push("    extra_hosts:");
    for (const eh of extraHosts) lines.push(`      - ${yamlQuote(eh)}`);
  }
  if (commandArgs.length > 0) {
    lines.push(
      `    command: [${commandArgs.map((a) => yamlQuote(a)).join(", ")}]`,
    );
  }
  if (networks.length > 0) {
    lines.push("    networks:");
    for (const net of networks) lines.push(`      - ${yamlQuote(net)}`);
  }

  const namedVolumes = volumes
    .map((v) => v.split(":")[0])
    .filter((src) => src && !src.startsWith("/") && !src.startsWith(".") && !src.startsWith("~"));
  if (namedVolumes.length > 0) {
    lines.push("", "volumes:");
    for (const vol of new Set(namedVolumes)) {
      lines.push(`  ${yamlQuote(vol)}:`);
    }
  }

  if (networks.length > 0) {
    lines.push("", "networks:");
    for (const net of new Set(networks)) {
      lines.push(`  ${yamlQuote(net)}:`, "    external: true");
    }
  }

  return {
    serviceName,
    image,
    composeYaml: lines.join("\n") + "\n",
    envKeys,
    warnings,
  };
}
