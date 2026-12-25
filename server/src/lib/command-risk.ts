export type CommandRiskLevel = "readonly" | "mutate" | "destructive";

export interface CommandRiskAssessment {
  riskLevel: CommandRiskLevel;
  reasons: string[];
}

const RISK_RANK: Record<CommandRiskLevel, number> = {
  readonly: 0,
  mutate: 1,
  destructive: 2,
};

export function maxRiskLevel(
  a: CommandRiskLevel,
  b: CommandRiskLevel,
): CommandRiskLevel {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

interface RiskRule {
  pattern: RegExp;
  reason: string;
}

const DESTRUCTIVE_RULES: readonly RiskRule[] = [
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?rm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/,
    reason: "Recursive file/directory deletion (rm -r)",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?rm\s+[^\n;|&]*(?:^|\s)(?:\/(?:$|\s|\*|etc|var|usr|bin|sbin|lib|lib64|boot|root|home|opt|srv|sys|proc)\b|~\/?\*(?:\s|$)|\$HOME\b)/,
    reason: "Deletes critical system or wildcard path",
  },
  {
    pattern: /\bfind\b[^\n;|&]*(?:\s-delete\b|\s-exec(?:dir)?\s+[^\n;|&]*\brm\b)/,
    reason: "Bulk deletion via find -delete or -exec rm",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|fdisk|sfdisk|gdisk|cfdisk|parted|wipefs|blkdiscard|shred)\b/,
    reason: "Disk partitioning, formatting, or secure wipe operation",
  },
  {
    pattern: /(?:^|[;&|(\n]\s*)(?:sudo\s+)?dd\b[^\n;|&]*\bof=\/dev\//,
    reason: "Raw block device overwrite using dd",
  },
  {
    pattern: />{1,2}\s*\/dev\/(?:sd[a-z]\d*|nvme\d+n\d+(?:p\d+)?|vd[a-z]\d*|hd[a-z]\d*|xvd[a-z]\d*|mmcblk\d+(?:p\d+)?|disk\d+|mapper\/[^\s]+)/,
    reason: "Redirects output directly to a block device",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:lvremove|vgremove|pvremove|zpool\s+destroy|zfs\s+destroy|btrfs\s+subvolume\s+delete|mdadm\s+[^\n;|&]*(?:--stop|--zero-superblock|--remove))\b/,
    reason: "Destructive storage pool or logical volume operation",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?chmod\b[^\n;|&]*(?:-R|--recursive)[^\n;|&]*(?:\b(?:0?777|0?000|a\+rwx)\b|\s\/(?:$|\s|etc|usr|var|bin|sbin|lib|boot)\b)/,
    reason: "Recursive permission change on sensitive or world-writable targets",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?chown\b[^\n;|&]*(?:-R|--recursive)[^\n;|&]*\s\/(?:$|\s|etc|usr|var|bin|sbin|lib|boot|root)\b/,
    reason: "Recursive ownership change on root or system directories",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:ip6?tables\s+[^\n;|&]*(?:-F|--flush|-X|--delete-chain|-P\s+INPUT\s+DROP)|nft\s+flush\s+ruleset|ufw\s+(?:disable|reset|default\s+deny)|firewall-cmd\s+[^\n;|&]*--remove-service=ssh)\b/,
    reason: "Flushes or resets firewall rules (risk of SSH lockout)",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:ip\s+link\s+set\s+\S+\s+down|ifconfig\s+\S+\s+down)\b/,
    reason: "Brings down a network interface (risk of losing connectivity)",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:shutdown|reboot|poweroff|halt|telinit\s+[06]|init\s+[06]|systemctl\s+(?:poweroff|reboot|halt|kexec|isolate\s+(?:rescue|emergency)))\b/,
    reason: "Shuts down or reboots the host",
  },
  {
    pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: "Fork bomb detected",
  },
  {
    pattern:
      /(?:curl|wget|fetch|http)\b[^\n|]*\|\s*(?:sudo\s+)?(?:env\s+\S+\s+)*(?:sh|bash|zsh|dash|ksh|ash|python3?|perl|ruby)\b/,
    reason: "Pipes remote content directly into a shell or interpreter",
  },
  {
    pattern:
      /\bbase64\b[^\n|]*(?:-d|--decode)[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|ash|eval)\b/,
    reason: "Decodes and executes obfuscated payload in a shell",
  },
  {
    pattern:
      /\b(?:sh|bash|zsh|source|\.)\b[^\n;|&]*(?:<\(\s*(?:curl|wget)\b|-c\s+["']?\$\((?:curl|wget)\b)|\beval\s+["']?\$\((?:curl|wget)\b/,
    reason: "Executes remote script via process substitution or eval",
  },
  {
    pattern:
      /(?:>{1,2}\s*|tee\s+(?:-a\s+)?|sed\s+[^\n;|&]*-i[^\n;|&]*\s+|(?:cp|mv|rm|install|ln|truncate)\s+[^\n;|&]*)(?:["']?)\/etc\//,
    reason: "Modifies system configuration under /etc/",
  },
  {
    pattern:
      /(?:>{1,2}\s*|tee\s+(?:-a\s+)?|sed\s+[^\n;|&]*-i[^\n;|&]*\s+|(?:cp|mv|rm|truncate|chmod|chown)\s+[^\n;|&]*)(?:["']?)(?:~\/|\/root\/|\/home\/[^/\s]+\/|\$HOME\/)?\.ssh\/authorized_keys\b/,
    reason: "Modifies SSH authorized_keys",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:userdel|groupdel|chpasswd|passwd|visudo|crontab\s+-r)\b/,
    reason: "Modifies system users, passwords, sudoers, or deletes crontab",
  },
  {
    pattern:
      /\b(?:DROP\s+(?:DATABASE|SCHEMA|TABLE)|TRUNCATE\s+TABLE|FLUSHALL|FLUSHDB)\b/i,
    reason: "Destructive database operation",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:docker\s+(?:system\s+prune\s+[^\n;|&]*-a|volume\s+(?:prune|rm)|rm\s+-f|rmi\s+-f|compose\b[^\n;|&]*\bdown\b[^\n;|&]*(?:\s-v\b|--volumes\b))|kubectl\s+delete\s+(?:namespace|ns|--all))\b/,
    reason: "Destructive container or cluster deletion",
  },
  {
    pattern: /(?:^|[;&|(\n]\s*)(?:sudo\s+)?kill\s+-9\s+1(?:\s|$)/,
    reason: "Attempts to kill PID 1",
  },
];

const MUTATE_RULES: readonly RiskRule[] = [
  {
    pattern:
      /(?:^|[^0-9&])(?:1|2|&)?>>?\s*(?!\/dev\/null\b)(?!&[12]\b)\S+/,
    reason: "Writes output to a file via shell redirection",
  },
  {
    pattern: /(?:^|[;&|(\n]\s*)(?:sudo\s+)?tee\s+(?!\/dev\/null\b)/,
    reason: "Writes output to a file using tee",
  },
  {
    pattern: /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:sed|perl)\b[^\n;|&]*\s-i\b/,
    reason: "Edits files in place",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:rm|unlink|mv|cp|mkdir|rmdir|touch|ln|chmod|chown|chgrp|truncate|install|rsync|scp|unzip|gunzip|bzip2|xz|patch)\b/,
    reason: "Modifies files, directories, or permissions",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?tar\b[^\n;|&]*(?:\s-[a-zA-Z]*[xcru]|[--](?:extract|create|append|update))/,
    reason: "Creates or extracts archive files on disk",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:systemctl\s+(?:start|stop|restart|reload|enable|disable|mask|unmask|daemon-reload|edit)|service\s+\S+\s+(?:start|stop|restart|reload))\b/,
    reason: "Changes system service state",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:kill|pkill|killall|renice)\b/,
    reason: "Signals or terminates running processes",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:apt(?:-get)?|yum|dnf|apk|pacman|zypper|brew|snap|flatpak)\s+(?:install|remove|purge|upgrade|dist-upgrade|full-upgrade|autoremove|update|add|del|reinstall)\b/,
    reason: "Modifies installed system packages",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:pip3?|npm|pnpm|yarn|cargo|gem|composer)\s+(?:install|uninstall|remove|update|upgrade|add)\b/,
    reason: "Modifies language packages",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?docker\s+(?:run|start|stop|restart|kill|rm|rmi|build|pull|push|prune|system\s+prune|image\s+prune|container\s+prune|network\s+prune|exec|cp|tag|compose\s+(?:up|down|restart|stop|start|rm|pull|build))\b/,
    reason: "Modifies Docker containers, images, or networks",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?kubectl\s+(?:apply|create|delete|patch|edit|replace|scale|rollout|exec|cordon|uncordon|drain|taint|label|annotate)\b/,
    reason: "Modifies Kubernetes resources",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:useradd|adduser|usermod|groupadd|crontab\s+-e|sysctl\s+-w|mount|umount|swapon|swapoff|ip6?tables|nft|ufw|firewall-cmd)\b/,
    reason: "Changes system, mount, user, or firewall configuration",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?git\s+(?:commit|push|pull|fetch|merge|rebase|reset|checkout|switch|clean|stash|cherry-pick|revert|tag\s+-d|branch\s+-[dD])\b/,
    reason: "Mutates Git working tree or repository history",
  },
  {
    pattern:
      /(?:^|[;&|(\n]\s*)(?:sudo\s+)?(?:curl\b[^\n;|&]*(?:\s-X\s*(?:POST|PUT|PATCH|DELETE)\b|\s(?:-d|--data|--data-raw|--data-binary|-F|--form|-o|--output|-O)\b)|wget\b(?!.*--spider)(?!.*-qO-\s*$)(?!.*-O\s*-\s*$))/,
    reason: "Sends mutating HTTP request or writes downloaded file",
  },
];

const PURE_READONLY_COMMANDS = new Set([
  "ls",
  "ll",
  "la",
  "dir",
  "pwd",
  "cd",
  "whoami",
  "id",
  "groups",
  "uname",
  "hostname",
  "hostnamectl",
  "uptime",
  "date",
  "cal",
  "timedatectl",
  "df",
  "du",
  "free",
  "top",
  "htop",
  "ps",
  "pgrep",
  "pstree",
  "pidof",
  "lsof",
  "ss",
  "netstat",
  "ping",
  "ping6",
  "traceroute",
  "tracepath",
  "mtr",
  "dig",
  "nslookup",
  "host",
  "whois",
  "cat",
  "tac",
  "nl",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "sort",
  "uniq",
  "cut",
  "tr",
  "fold",
  "fmt",
  "paste",
  "join",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "awk",
  "gawk",
  "mawk",
  "sed",
  "jq",
  "yq",
  "column",
  "rev",
  "strings",
  "hexdump",
  "xxd",
  "od",
  "find",
  "locate",
  "which",
  "whereis",
  "type",
  "command",
  "file",
  "stat",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "md5sum",
  "sha1sum",
  "sha256sum",
  "sha512sum",
  "cksum",
  "diff",
  "cmp",
  "comm",
  "env",
  "printenv",
  "set",
  "echo",
  "printf",
  "true",
  "false",
  "test",
  "[",
  "[[",
  "dmesg",
  "journalctl",
  "lsblk",
  "lscpu",
  "lspci",
  "lsusb",
  "lsmod",
  "blkid",
  "findmnt",
  "vmstat",
  "iostat",
  "mpstat",
  "sar",
  "pidstat",
  "nproc",
  "getent",
  "last",
  "lastlog",
  "who",
  "w",
  "ulimit",
  "history",
  "alias",
  "help",
  "man",
  "info",
  "tree",
  "ncdu",
  "iotop",
  "iftop",
  "arp",
  "route",
  "resolvectl",
  "curl",
  "xargs",
  "watch",
  "timeout",
]);

function unwrapTernsshWrapper(command: string): string {
  const match = command.match(
    /cat\s+>\s+"\$script"\s+<<\s+'([^']+)'\n([\s\S]*?)\n\1(?:\n|$)/,
  );
  if (match && match[2]) {
    return match[2];
  }
  return command;
}

function stripCommentsAndJoinContinuations(text: string): string {
  const joined = text.replace(/\r\n/g, "\n").replace(/\\\n/g, " ");
  return joined
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith("#");
    })
    .join("\n");
}

function splitCommandSegments(normalized: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      const two = normalized.slice(i, i + 2);
      if (two === "&&" || two === "||") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        i += 1;
        continue;
      }
      if (ch === ";" || ch === "|" || ch === "\n") {
        if (current.trim()) segments.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function isSegmentKnownReadonly(segment: string): boolean {
  let trimmed = segment.trim();
  if (!trimmed) return true;

  // Strip shell keywords/wrappers that don't themselves mutate
  if (
    /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|\{|\}|\(|\))$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  // Shell loop / case headers (any $(...) inside them is checked recursively)
  if (/^(?:for\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b|case\s+.+\s+in$)/.test(trimmed)) {
    return true;
  }
  // Strip leading compound-command keywords so inner command is inspected
  trimmed = trimmed.replace(
    /^(?:(?:if|elif|while|until|then|else|do)\s+)+/,
    "",
  );
  // Pure variable assignment like FOO=bar (without command substitution checked separately)
  if (/^[A-Za-z_][A-Za-z0-9_]*=(?:[^\s]*|"[^"]*"|'[^']*')$/.test(trimmed)) {
    return true;
  }

  // Strip leading env var assignments and sudo/nice/ionice/time
  trimmed = trimmed.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "");
  trimmed = trimmed.replace(
    /^(?:sudo(?:\s+-[A-Za-z]+(?:\s+\S+)?)*\s+|time\s+|nice(?:\s+-n\s+\S+)?\s+|nohup\s+|!\s+)+/,
    "",
  );
  trimmed = trimmed.replace(/^[(\s]+/, "").trim();
  if (!trimmed) return true;

  const tokens = trimmed.split(/\s+/);
  const cmd = tokens[0]?.replace(/^.*\//, "") ?? "";
  const sub = tokens[1] ?? "";

  if (!cmd) return true;

  if (cmd === "systemctl") {
    return /^(?:status|list-units|list-unit-files|list-sockets|list-timers|is-active|is-enabled|is-failed|cat|show|get-default)$/.test(
      sub,
    );
  }
  if (cmd === "docker") {
    if (sub === "compose") {
      const sub2 = tokens[2] ?? "";
      return /^(?:ps|logs|config|ls|top|images|version)$/.test(sub2);
    }
    return /^(?:ps|logs|inspect|images|stats|info|version|top|port|diff|events|search|network|volume)$/.test(
      sub,
    ) && !/\b(?:rm|prune|create|connect|disconnect)\b/.test(trimmed);
  }
  if (cmd === "kubectl") {
    return /^(?:get|describe|logs|top|explain|version|cluster-info|api-resources|api-versions|config)$/.test(
      sub,
    ) && !/\b(?:set|delete|unset|use-context)\b/.test(trimmed);
  }
  if (cmd === "git") {
    return /^(?:status|log|diff|show|branch|tag|remote|rev-parse|describe|blame|ls-files|shortlog)$/.test(
      sub,
    ) && !/\s-(?:d|D)\b/.test(trimmed);
  }
  if (cmd === "ip") {
    return /^(?:a|addr|address|r|route|l|link|n|neigh|s|-s|-br|-c|-4|-6)$/.test(
      sub,
    ) && !/\b(?:add|del|delete|set|change|replace|flush)\b/.test(trimmed);
  }
  if (cmd === "ifconfig") {
    return !/\b(?:up|down|add|del|netmask|mtu|hw)\b/.test(trimmed);
  }
  if (cmd === "crontab") {
    return /\s-l\b/.test(trimmed);
  }
  if (cmd === "sysctl") {
    return !/\s-w\b/.test(trimmed) && !/=/.test(trimmed);
  }
  if (cmd === "journalctl") {
    return !/--(?:vacuum|rotate|flush|relinquish)/.test(trimmed);
  }
  if (cmd === "awk" || cmd === "gawk" || cmd === "mawk") {
    return !/\bsystem\s*\(/.test(trimmed) && !/\s-i\s+inplace\b/.test(trimmed);
  }
  if (cmd === "sed") {
    return !/\s-i\b/.test(trimmed);
  }
  if (cmd === "mount") {
    return tokens.length === 1;
  }

  return PURE_READONLY_COMMANDS.has(cmd);
}

function extractCommandSubstitutions(text: string): string[] {
  const results: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        results.push(text.slice(i + 2, j - 1));
      }
      i = j;
      continue;
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        results.push(text.slice(i + 1, end));
        i = end + 1;
        continue;
      }
    }
    i += 1;
  }
  return results;
}

export function assessCommandRisk(command: string): CommandRiskAssessment {
  const trimmed = command.trim();
  if (!trimmed) {
    return { riskLevel: "readonly", reasons: [] };
  }

  const unwrapped = unwrapTernsshWrapper(trimmed);
  const normalized = stripCommentsAndJoinContinuations(unwrapped);
  if (!normalized) {
    return { riskLevel: "readonly", reasons: [] };
  }

  let riskLevel: CommandRiskLevel = "readonly";
  const reasonSet = new Set<string>();

  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.pattern.test(normalized)) {
      riskLevel = maxRiskLevel(riskLevel, "destructive");
      reasonSet.add(rule.reason);
    }
  }

  for (const rule of MUTATE_RULES) {
    if (rule.pattern.test(normalized)) {
      riskLevel = maxRiskLevel(riskLevel, "mutate");
      reasonSet.add(rule.reason);
    }
  }

  // Recursively inspect command substitutions $(...) and `...`
  const substitutions = extractCommandSubstitutions(normalized);
  for (const sub of substitutions) {
    if (sub.trim() && sub.trim() !== normalized) {
      const subResult = assessCommandRisk(sub);
      riskLevel = maxRiskLevel(riskLevel, subResult.riskLevel);
      for (const reason of subResult.reasons) {
        reasonSet.add(reason);
      }
    }
  }

  // If no destructive/mutate rule matched, verify all segments are known read-only
  if (riskLevel === "readonly") {
    const segments = splitCommandSegments(normalized);
    for (const segment of segments) {
      if (!isSegmentKnownReadonly(segment)) {
        riskLevel = "mutate";
        reasonSet.add("Executes a non-readonly command or custom script");
        break;
      }
    }
  }

  return {
    riskLevel,
    reasons: Array.from(reasonSet),
  };
}
