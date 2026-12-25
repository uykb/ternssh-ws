export interface ComposePreset {
  id: string;
  name: string;
  category: "database" | "infra" | "app";
  description: string;
  composeYaml: string;
  defaultEnv: Record<string, string>;
}

/**
 * Clean-room Docker Compose presets inspired by common self-hosted stacks.
 * Secrets are intentionally referenced via `.env` variables rather than hardcoded.
 */
export const COMPOSE_PRESETS: readonly ComposePreset[] = [
  {
    id: "postgresql",
    name: "PostgreSQL 16",
    category: "database",
    description: "Relational database with persistent volume and healthcheck.",
    defaultEnv: {
      POSTGRES_DB: "app",
      POSTGRES_USER: "postgres",
      POSTGRES_PASSWORD: "change_me",
      POSTGRES_PORT: "5432",
    },
    composeYaml: `services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: \${POSTGRES_DB:-app}
      POSTGRES_USER: \${POSTGRES_USER:-postgres}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?set in .env}
    ports:
      - "127.0.0.1:\${POSTGRES_PORT:-5432}:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-postgres}"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  pgdata:
`,
  },
  {
    id: "mysql",
    name: "MySQL 8",
    category: "database",
    description: "MySQL 8.0 server bound to localhost with persistent storage.",
    defaultEnv: {
      MYSQL_DATABASE: "app",
      MYSQL_USER: "app",
      MYSQL_PASSWORD: "change_me",
      MYSQL_ROOT_PASSWORD: "change_me_root",
      MYSQL_PORT: "3306",
    },
    composeYaml: `services:
  mysql:
    image: mysql:8.0
    restart: unless-stopped
    environment:
      MYSQL_DATABASE: \${MYSQL_DATABASE:-app}
      MYSQL_USER: \${MYSQL_USER:-app}
      MYSQL_PASSWORD: \${MYSQL_PASSWORD:?set in .env}
      MYSQL_ROOT_PASSWORD: \${MYSQL_ROOT_PASSWORD:?set in .env}
    ports:
      - "127.0.0.1:\${MYSQL_PORT:-3306}:3306"
    volumes:
      - mysqldata:/var/lib/mysql

volumes:
  mysqldata:
`,
  },
  {
    id: "valkey",
    name: "Valkey (Redis)",
    category: "database",
    description: "High-performance Redis-compatible in-memory store.",
    defaultEnv: {
      VALKEY_PASSWORD: "change_me",
      VALKEY_PORT: "6379",
    },
    composeYaml: `services:
  valkey:
    image: valkey/valkey:8-alpine
    restart: unless-stopped
    command: ["valkey-server", "--appendonly", "yes", "--requirepass", "\${VALKEY_PASSWORD:?set in .env}"]
    ports:
      - "127.0.0.1:\${VALKEY_PORT:-6379}:6379"
    volumes:
      - valkeydata:/data

volumes:
  valkeydata:
`,
  },
  {
    id: "mongodb",
    name: "MongoDB 7",
    category: "database",
    description: "Document database bound to localhost with auth enabled.",
    defaultEnv: {
      MONGO_INITDB_ROOT_USERNAME: "root",
      MONGO_INITDB_ROOT_PASSWORD: "change_me",
      MONGO_PORT: "27017",
    },
    composeYaml: `services:
  mongo:
    image: mongo:7
    restart: unless-stopped
    environment:
      MONGO_INITDB_ROOT_USERNAME: \${MONGO_INITDB_ROOT_USERNAME:-root}
      MONGO_INITDB_ROOT_PASSWORD: \${MONGO_INITDB_ROOT_PASSWORD:?set in .env}
    ports:
      - "127.0.0.1:\${MONGO_PORT:-27017}:27017"
    volumes:
      - mongodata:/data/db

volumes:
  mongodata:
`,
  },
  {
    id: "caddy",
    name: "Caddy Reverse Proxy",
    category: "infra",
    description: "Automatic HTTPS reverse proxy with HTTP/3 support.",
    defaultEnv: {},
    composeYaml: `services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

volumes:
  caddy_data:
  caddy_config:
`,
  },
  {
    id: "nginx-proxy-manager",
    name: "Nginx Proxy Manager",
    category: "infra",
    description: "Visual reverse proxy with Let's Encrypt SSL management.",
    defaultEnv: {},
    composeYaml: `services:
  npm:
    image: jc21/nginx-proxy-manager:latest
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "127.0.0.1:81:81"
    volumes:
      - npm_data:/data
      - npm_letsencrypt:/etc/letsencrypt

volumes:
  npm_data:
  npm_letsencrypt:
`,
  },
  {
    id: "uptime-kuma",
    name: "Uptime Kuma",
    category: "app",
    description: "Lightweight self-hosted uptime monitoring dashboard.",
    defaultEnv: { KUMA_PORT: "3001" },
    composeYaml: `services:
  uptime-kuma:
    image: louislam/uptime-kuma:1
    restart: unless-stopped
    ports:
      - "\${KUMA_PORT:-3001}:3001"
    volumes:
      - kuma_data:/app/data

volumes:
  kuma_data:
`,
  },
  {
    id: "n8n",
    name: "n8n Automation",
    category: "app",
    description: "Workflow automation engine with persistent local storage.",
    defaultEnv: {
      N8N_PORT: "5678",
      GENERIC_TIMEZONE: "Asia/Shanghai",
    },
    composeYaml: `services:
  n8n:
    image: docker.n8n.io/n8nio/n8n:latest
    restart: unless-stopped
    ports:
      - "\${N8N_PORT:-5678}:5678"
    environment:
      GENERIC_TIMEZONE: \${GENERIC_TIMEZONE:-UTC}
      TZ: \${GENERIC_TIMEZONE:-UTC}
    volumes:
      - n8n_data:/home/node/.n8n

volumes:
  n8n_data:
`,
  },
  {
    id: "vaultwarden",
    name: "Vaultwarden",
    category: "app",
    description: "Lightweight Bitwarden-compatible password vault.",
    defaultEnv: {
      VW_PORT: "8088",
      SIGNUPS_ALLOWED: "false",
    },
    composeYaml: `services:
  vaultwarden:
    image: vaultwarden/server:latest
    restart: unless-stopped
    environment:
      SIGNUPS_ALLOWED: \${SIGNUPS_ALLOWED:-false}
    ports:
      - "127.0.0.1:\${VW_PORT:-8088}:80"
    volumes:
      - vw_data:/data

volumes:
  vw_data:
`,
  },
  {
    id: "gitea",
    name: "Gitea",
    category: "app",
    description: "Self-hosted lightweight Git service with SSH & web UI.",
    defaultEnv: {
      GITEA_HTTP_PORT: "3000",
      GITEA_SSH_PORT: "2222",
    },
    composeYaml: `services:
  gitea:
    image: gitea/gitea:1-rootless
    restart: unless-stopped
    ports:
      - "\${GITEA_HTTP_PORT:-3000}:3000"
      - "\${GITEA_SSH_PORT:-2222}:2222"
    volumes:
      - gitea_data:/var/lib/gitea
      - gitea_config:/etc/gitea

volumes:
  gitea_data:
  gitea_config:
`,
  },
  {
    id: "memos",
    name: "Memos",
    category: "app",
    description: "Privacy-first note-taking service in a single container.",
    defaultEnv: { MEMOS_PORT: "5230" },
    composeYaml: `services:
  memos:
    image: neosmemo/memos:stable
    restart: unless-stopped
    ports:
      - "\${MEMOS_PORT:-5230}:5230"
    volumes:
      - memos_data:/var/opt/memos

volumes:
  memos_data:
`,
  },
  {
    id: "grafana",
    name: "Grafana",
    category: "app",
    description: "Observability & metrics visualization dashboards.",
    defaultEnv: {
      GRAFANA_PORT: "3002",
      GF_SECURITY_ADMIN_PASSWORD: "change_me",
    },
    composeYaml: `services:
  grafana:
    image: grafana/grafana-oss:latest
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_PASSWORD: \${GF_SECURITY_ADMIN_PASSWORD:?set in .env}
    ports:
      - "127.0.0.1:\${GRAFANA_PORT:-3002}:3000"
    volumes:
      - grafana_data:/var/lib/grafana

volumes:
  grafana_data:
`,
  },
];
