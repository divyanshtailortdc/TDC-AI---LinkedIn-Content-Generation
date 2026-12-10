variable "project_id" {
  description = "The Google Cloud project to deploy into."
  type        = string
}

variable "region" {
  description = "Region for Cloud Run, Cloud SQL and Artifact Registry."
  type        = string
  default     = "asia-south1"
}

variable "service_name" {
  description = "Name of the Cloud Run service; also prefixes the other resources."
  type        = string
  default     = "tdc-linkedin"
}

variable "image_tag" {
  description = "Tag of the app image in Artifact Registry. Leave null on the first apply, before any image is pushed: a public placeholder runs instead."
  type        = string
  default     = null
}

variable "app_url" {
  description = "The URL people open the app at. Defaults to the service's run.app URL; set it when you map a custom domain."
  type        = string
  default     = null
}

variable "db_tier" {
  description = "Cloud SQL machine tier (Enterprise edition)."
  type        = string
  default     = "db-g1-small"
}

variable "admin_user_ids" {
  description = "Comma-separated user IDs given the admin role."
  type        = string
  default     = ""
}

variable "separate_worker" {
  description = "Run the job worker and scheduler in a Cloud Run service of their own (about $55 a month more) instead of inside the app's. Turn on if the event-loop delay log shows research runs slowing pages (README.md, \"Checking page latency during runs\")."
  type        = bool
  default     = false
}

variable "research_mode" {
  description = "How runs research the web: 'fixed' or 'agent'."
  type        = string
  default     = "fixed"
}

variable "ai_spend_limit_usd" {
  description = "What one user may spend on AI over any 30 days, in US dollars, across all their identities."
  type        = number
  default     = 100
}

variable "ai_daily_spend_limit_usd" {
  description = "What one user may spend on AI over any 24 hours, in US dollars, across all their identities."
  type        = number
  default     = 20
}

variable "ai_inbox_daily_limit_usd" {
  description = "What one identity's inbox may spend on AI over any 24 hours, in US dollars (reading received email, which anyone can send)."
  type        = number
  default     = 2
}

# Secrets. Each one that is set is stored in Secret Manager and passed to the
# app; leave the ones you don't use empty.

variable "ai_gateway_api_key" {
  type      = string
  default   = ""
  sensitive = true
}

variable "anthropic_api_key" {
  type      = string
  default   = ""
  sensitive = true
}

variable "serper_api_key" {
  type      = string
  default   = ""
  sensitive = true
}

variable "google_client_id" {
  type      = string
  default   = ""
  sensitive = true
}

variable "google_client_secret" {
  type      = string
  default   = ""
  sensitive = true
}

# Outgoing email: sign-up/sign-in verification codes and password reset codes
# (docs/AUTHENTICATION.md, "Email (SMTP)"). Until smtp_from and the password
# are set, nobody can confirm an email address, so email sign-up cannot
# finish.
variable "smtp_host" {
  type    = string
  default = "smtp.gmail.com"
}

variable "smtp_port" {
  type    = number
  default = 587
}

variable "smtp_user" {
  description = "The sending mailbox, e.g. noreply@tdccommerce.com."
  type        = string
  default     = ""
}

variable "smtp_from" {
  description = "The sender, e.g. \"TDC Commerce <noreply@tdccommerce.com>\"."
  type        = string
  default     = ""
}

variable "smtp_password" {
  description = "The mailbox's Google App Password (not its normal password)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "smtp_daily_limit" {
  description = "Most emails sent in any 24 hours; under Google Workspace's ~2000 a day."
  type        = number
  default     = 1500
}

