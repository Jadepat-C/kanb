use clap::Args;

#[derive(Args, Debug, Clone)]
pub struct Config {
    #[arg(long, env = "DATABASE_URL")]
    pub database_url: String,

    #[arg(long, env = "BIND_ADDR", default_value = "0.0.0.0:8080")]
    pub bind_addr: String,

    /// Public origin(s) of the site, comma separated, e.g. https://kanban.example.com.
    /// Mutating requests whose Origin header is not listed are rejected (CSRF protection).
    #[arg(long, env = "PUBLIC_ORIGIN", default_value = "http://localhost:5173")]
    pub public_origin: String,

    /// Mark the session cookie `Secure` (set true when served over HTTPS).
    #[arg(long, env = "COOKIE_SECURE", default_value_t = false)]
    pub cookie_secure: bool,

    #[arg(long, env = "SESSION_DAYS", default_value_t = 30)]
    pub session_days: i64,

    /// Directory with the built frontend (served as SPA). Empty = API only.
    #[arg(long, env = "STATIC_DIR", default_value = "")]
    pub static_dir: String,

    #[arg(long, env = "S3_ENDPOINT", default_value = "http://127.0.0.1:58333")]
    pub s3_endpoint: String,
    #[arg(long, env = "S3_BUCKET", default_value = "kanban")]
    pub s3_bucket: String,
    #[arg(long, env = "S3_ACCESS_KEY", default_value = "devaccesskey")]
    pub s3_access_key: String,
    #[arg(long, env = "S3_SECRET_KEY", default_value = "devsecretkey", hide_env_values = true)]
    pub s3_secret_key: String,
    #[arg(long, env = "S3_REGION", default_value = "us-east-1")]
    pub s3_region: String,

    /// Development/testing only: deliver ALL email to this plain-SMTP host:port (e.g. Mailpit at 127.0.0.1:51025)
    /// instead of the SMTP server configured in the app, so tests can never email real people.
    #[arg(long, env = "MAIL_REDIRECT")]
    pub mail_redirect: Option<String>,

    /// 64 hex characters (`kanban gen-key`): encrypts the SMTP password, webhook secrets and 2FA secrets in the database.
    /// Keep it safe and with your backups: without it those secrets can't be read.
    #[arg(long, env = "SECRET_KEY", hide_env_values = true)]
    pub secret_key: Option<String>,

    /// Development/testing only: send ALL contact-point requests (Discord, Slack, …) to this base URL instead,
    /// keeping the path; the real target goes in an `X-Original-Url` header.
    #[arg(long, env = "WEBHOOK_REDIRECT")]
    pub webhook_redirect: Option<String>,

    #[arg(long, env = "MAX_UPLOAD_MB", default_value_t = 50)]
    pub max_upload_mb: usize,

    /// Total space all uploaded files together may take, in GB (1 GB = 10^9 bytes). Once reached, uploads are refused
    /// with "storage_full" until files are deleted. 0 (the default) = no limit.
    #[arg(long, env = "MAX_STORAGE_GB", default_value_t = 0.0)]
    pub max_storage_gb: f64,

    /// Behind a reverse proxy (the default setup), take the client's address from the proxy's X-Forwarded-For when
    /// the connection comes from a local/private address. Set false when the app is reachable directly, without a
    /// proxy, so clients can't fake their address to dodge sign-in rate limits.
    #[arg(long, env = "TRUST_PROXY", default_value_t = true, action = clap::ArgAction::Set)]
    pub trust_proxy: bool,

    /// Let people create their own account on the sign-in page (/register). Off by default: only admins create
    /// accounts. Whether new accounts need an admin's approval is chosen in Admin → Users.
    #[arg(long, env = "ALLOW_SIGNUP", default_value_t = false, action = clap::ArgAction::Set)]
    pub allow_signup: bool,

    /// Code asked for when creating the first admin in the browser (deploy/setup.sh writes one). If unset and there
    /// are no accounts yet, a random code is printed in the server log at startup.
    #[arg(long, env = "SETUP_CODE", hide_env_values = true)]
    pub setup_code: Option<String>,

    /// How many large responses (a whole board, a calendar, an export) are built at the same time. Each takes
    /// several times its size in memory while it's built; the rest wait their turn, so memory stays bounded.
    #[arg(long, env = "HEAVY_REQUESTS", default_value_t = 4)]
    pub heavy_requests: usize,

    /// How many uploads (attachments, profile pictures) are received at the same time; the rest wait their turn.
    /// Each one in progress takes tens of MB of memory for a large file, so this keeps a small server from running
    /// out when several people upload at once.
    #[arg(long, env = "UPLOAD_SLOTS", default_value_t = 2)]
    pub upload_slots: usize,

    /// Prometheus metrics at http://METRICS_ADDR/metrics, e.g. 0.0.0.0:9091. A separate address on purpose: don't
    /// route it through your reverse proxy. Unset (the default) = no metrics.
    #[arg(long, env = "METRICS_ADDR")]
    pub metrics_addr: Option<String>,

    /// Standby mode: set on a backup copy of the server while it stands in for the main one. The value is when its
    /// data was copied (RFC 3339, e.g. 2026-11-29T14:15:00+07:00). Every page then shows a banner saying so, and
    /// attachments and pictures answer "files unavailable" instead of waiting for a file store that isn't there.
    #[arg(long, env = "STANDBY_DATA_AS_OF")]
    pub standby_data_as_of: Option<String>,

    /// Standby mode only: a folder where the standby keeps files uploaded while it stands in (attachments, pictures).
    /// Files from before the copy stay on the main server and answer "file_on_main_server"; `kanban import-files`
    /// moves the new ones into the main file store at switch-back. Unset = no uploads on the standby.
    #[arg(long, env = "STANDBY_FILES_DIR")]
    pub standby_files_dir: Option<String>,

    /// Standby mode only: how much the files in STANDBY_FILES_DIR may take together, in GB (10^9 bytes). Keeps
    /// uploads from filling the standby's disk. 0 = no limit.
    #[arg(long, env = "STANDBY_FILES_MAX_GB", default_value_t = 2.0)]
    pub standby_files_max_gb: f64,
}

impl Config {
    /// When standby mode's data was copied, or None when this is a normal server.
    pub fn standby_since(&self) -> anyhow::Result<Option<chrono::DateTime<chrono::FixedOffset>>> {
        match self.standby_data_as_of.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            None => Ok(None),
            Some(v) => Ok(Some(chrono::DateTime::parse_from_rfc3339(v).map_err(|e| anyhow::anyhow!("not an RFC 3339 time ({e}): {v}"))?)),
        }
    }

    pub fn standby(&self) -> bool {
        self.standby_data_as_of.as_deref().is_some_and(|v| !v.trim().is_empty())
    }

    /// The standby's own folder for new uploads (standby mode with STANDBY_FILES_DIR set), else None.
    pub fn standby_files_dir(&self) -> Option<&str> {
        if !self.standby() {
            return None;
        }
        self.standby_files_dir.as_deref().map(str::trim).filter(|v| !v.is_empty())
    }

    pub fn origins(&self) -> Vec<String> {
        self.public_origin
            .split(',')
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }
}
