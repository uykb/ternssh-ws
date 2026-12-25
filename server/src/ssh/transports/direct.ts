import { connectToHost } from "../../lib/resolve-host";
import type { DuplexByteStream, TransportDialer } from "./types";

export interface DirectTcpDialerOptions {
  env?: Env;
  useSystemDns?: boolean;
}

export class DirectTcpDialer implements TransportDialer {
  readonly name = "direct";
  private readonly env?: Env;
  private readonly useSystemDns?: boolean;

  constructor(options: DirectTcpDialerOptions = {}) {
    this.env = options.env;
    this.useSystemDns = options.useSystemDns;
  }

  async dial(targetHost: string, targetPort: number): Promise<DuplexByteStream> {
    const socket = await connectToHost(targetHost, targetPort, {
      env: this.env,
      useSystemDns: this.useSystemDns,
    });

    let closed = false;
    return {
      readable: socket.readable,
      writable: socket.writable,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await socket.close();
        } catch {
          // ignore
        }
      },
    };
  }
}
