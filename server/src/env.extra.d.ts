interface Env {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  CREDENTIAL_MASTER_KEYS?: string;
  ALLOWED_ORIGINS?: string;
  TRUST_PROXY?: string;
  STRICT_HOST_KEY_VERIFY?: string;
  USE_SYSTEM_DNS?: string;
  IDLE_TIMEOUT?: string;
  ASSETS: Fetcher;
}
