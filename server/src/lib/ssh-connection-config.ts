import { parsePrivateKeyCredential } from "../lib/private-key-credential";
import type { ServerRecord } from "../types";
import type { SSHConnectionConfig } from "../ssh/types";

export function buildSSHConnectionConfig(
  serverRecord: ServerRecord & { tailscale_ssh?: number | boolean },
  credential: string,
): SSHConnectionConfig {
  if (Boolean(serverRecord.tailscale_ssh)) {
    return {
      host: serverRecord.host,
      port: serverRecord.port,
      username: serverRecord.username,
      password: "",
      authMethod: "none",
      cols: 120,
      rows: 40,
    };
  }

  if (serverRecord.auth_type === "password") {
    return {
      host: serverRecord.host,
      port: serverRecord.port,
      username: serverRecord.username,
      password: credential,
      authMethod: "password",
      cols: 120,
      rows: 40,
    };
  }

  const parsed = parsePrivateKeyCredential(credential);
  return {
    host: serverRecord.host,
    port: serverRecord.port,
    username: serverRecord.username,
    password: "",
    authMethod: "publickey",
    privateKey: parsed.privateKey,
    privateKeyPassphrase: parsed.passphrase,
    cols: 120,
    rows: 40,
  };
}
