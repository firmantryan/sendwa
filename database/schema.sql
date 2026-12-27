-- SendWA database schema (MySQL 8 / MariaDB 10.6+).
-- Dijalankan otomatis saat aplikasi start; tidak perlu di-import manual.
-- Applied automatically at startup; no manual import needed.
-- wa_auth_state holds serialized Baileys session keys: never edit by hand.

CREATE TABLE IF NOT EXISTS users (
  id char(36) NOT NULL,
  name varchar(100) NOT NULL,
  email varchar(150) NOT NULL,
  google_id varchar(40) DEFAULT NULL,
  password_hash varchar(255) DEFAULT NULL,
  role enum('admin','cs') NOT NULL DEFAULT 'cs',
  owner_id char(36) DEFAULT NULL,
  status enum('active','suspended') NOT NULL DEFAULT 'active',
  last_login_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  totp_secret varchar(255) DEFAULT NULL,
  totp_enabled tinyint(1) NOT NULL DEFAULT 0,
  totp_last_step bigint(20) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY email (email),
  UNIQUE KEY google_id (google_id),
  KEY idx_users_owner (owner_id),
  CONSTRAINT fk_users_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_logs (
  id char(36) NOT NULL,
  user_id char(36) DEFAULT NULL,
  action varchar(100) NOT NULL,
  target_id char(36) DEFAULT NULL,
  ip_address varchar(45) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY user_id (user_id),
  KEY idx_log_created (created_at),
  CONSTRAINT activity_logs_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_logs (
  id char(36) NOT NULL,
  created_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  user_id char(36) DEFAULT NULL,
  bot_id char(36) DEFAULT NULL,
  source varchar(20) NOT NULL DEFAULT 'chat_ai',
  provider_name varchar(80) DEFAULT NULL,
  kind varchar(20) DEFAULT NULL,
  model varchar(100) DEFAULT NULL,
  status enum('ok','error') NOT NULL,
  error_type varchar(20) DEFAULT NULL,
  message varchar(500) DEFAULT NULL,
  ms int(11) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_ai_logs_created (created_at),
  KEY idx_ai_logs_status (status,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_providers (
  id char(36) NOT NULL,
  kind enum('openai','gemini','claude','dattio','compat') NOT NULL,
  name varchar(80) NOT NULL,
  base_url varchar(200) DEFAULT NULL,
  api_key_enc text NOT NULL,
  key_hint varchar(12) NOT NULL DEFAULT '',
  is_active tinyint(1) NOT NULL DEFAULT 1,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_models (
  id char(36) NOT NULL,
  provider_id char(36) NOT NULL,
  model varchar(100) NOT NULL,
  label varchar(80) DEFAULT NULL,
  sort_order int(11) NOT NULL DEFAULT 0,
  is_enabled tinyint(1) NOT NULL DEFAULT 1,
  last_status enum('new','ok','error') NOT NULL DEFAULT 'new',
  last_error varchar(255) DEFAULT NULL,
  last_ms int(11) DEFAULT NULL,
  last_used_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ai_models (provider_id,model),
  KEY idx_ai_models_sort (sort_order),
  CONSTRAINT fk_ai_models_provider FOREIGN KEY (provider_id) REFERENCES ai_providers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  name varchar(100) NOT NULL,
  key_prefix varchar(16) NOT NULL,
  key_hash char(64) NOT NULL,
  last_used_at datetime DEFAULT NULL,
  revoked_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_key_hash (key_hash),
  KEY user_id (user_id),
  CONSTRAINT api_keys_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS devices (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  name varchar(100) NOT NULL,
  phone_number varchar(20) DEFAULT NULL,
  wa_name varchar(100) DEFAULT NULL,
  status enum('disconnected','connecting','qr','connected','logged_out','banned') NOT NULL DEFAULT 'disconnected',
  connect_method enum('qr','pairing_code') NOT NULL DEFAULT 'qr',
  min_delay_sec int(11) NOT NULL DEFAULT 3,
  max_delay_sec int(11) NOT NULL DEFAULT 8,
  auto_read_incoming tinyint(1) NOT NULL DEFAULT 0,
  link_preview tinyint(1) NOT NULL DEFAULT 1,
  button_mode enum('interactive','interactive_alt') NOT NULL DEFAULT 'interactive',
  last_connected_at datetime DEFAULT NULL,
  last_disconnect_reason varchar(100) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  flood_chat_10min int(11) NOT NULL DEFAULT 10,
  flood_chat_hour int(11) NOT NULL DEFAULT 40,
  flood_device_hour int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_device_user (user_id),
  KEY idx_device_status (status),
  CONSTRAINT devices_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auto_replies (
  id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  trigger_type enum('keyword','button') NOT NULL DEFAULT 'keyword',
  keyword varchar(100) DEFAULT NULL,
  match_type enum('exact','contains','starts_with') NOT NULL DEFAULT 'contains',
  trigger_button_id varchar(100) DEFAULT NULL,
  reply_text text NOT NULL,
  reply_media_url varchar(500) DEFAULT NULL,
  only_private_chat tinyint(1) NOT NULL DEFAULT 1,
  is_active tinyint(1) NOT NULL DEFAULT 1,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY device_id (device_id),
  CONSTRAINT auto_replies_ibfk_1 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bots (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  name varchar(80) NOT NULL DEFAULT 'Bot saya',
  bot_name varchar(60) NOT NULL DEFAULT 'Asisten',
  is_active tinyint(1) NOT NULL DEFAULT 0,
  fallback_mode enum('ai','repeat','text') NOT NULL DEFAULT 'repeat',
  fallback_text varchar(500) DEFAULT NULL,
  miss_limit int(11) NOT NULL DEFAULT 3,
  handoff_text varchar(500) DEFAULT NULL,
  release_text varchar(500) DEFAULT NULL,
  idle_minutes int(11) NOT NULL DEFAULT 30,
  human_return_hours int(11) NOT NULL DEFAULT 6,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  test_mode tinyint(1) NOT NULL DEFAULT 0,
  humanize tinyint(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bot_device (device_id),
  KEY idx_bot_user (user_id),
  CONSTRAINT bots_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT bots_ibfk_2 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_ai_models (
  id char(36) NOT NULL,
  bot_id char(36) NOT NULL,
  sort_order int(11) NOT NULL DEFAULT 0,
  label varchar(80) DEFAULT NULL,
  provider enum('openai','gemini','claude','dattio') NOT NULL,
  model varchar(80) NOT NULL,
  api_key_enc text NOT NULL,
  is_enabled tinyint(1) NOT NULL DEFAULT 1,
  last_status enum('new','ok','error') NOT NULL DEFAULT 'new',
  last_error varchar(255) DEFAULT NULL,
  last_used_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_aim_bot (bot_id,sort_order),
  CONSTRAINT bot_ai_models_ibfk_1 FOREIGN KEY (bot_id) REFERENCES bots (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS google_connections (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  google_email varchar(190) DEFAULT NULL,
  refresh_token_enc text NOT NULL,
  scope varchar(400) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_gconn_user (user_id),
  CONSTRAINT google_connections_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS data_sources (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  connection_id char(36) DEFAULT NULL,
  kind enum('google_sheet','csv_link') NOT NULL,
  name varchar(120) NOT NULL,
  spreadsheet_id varchar(120) DEFAULT NULL,
  sheet_title varchar(120) DEFAULT NULL,
  url varchar(600) DEFAULT NULL,
  cache_seconds int(11) NOT NULL DEFAULT 30,
  last_status enum('new','ok','error') NOT NULL DEFAULT 'new',
  last_error varchar(255) DEFAULT NULL,
  last_ok_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ds_user (user_id),
  KEY connection_id (connection_id),
  CONSTRAINT data_sources_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT data_sources_ibfk_2 FOREIGN KEY (connection_id) REFERENCES google_connections (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_nodes (
  id char(36) NOT NULL,
  bot_id char(36) NOT NULL,
  node_type varchar(20) NOT NULL,
  name varchar(80) NOT NULL DEFAULT '',
  pos_x int(11) NOT NULL DEFAULT 0,
  pos_y int(11) NOT NULL DEFAULT 0,
  msg_type varchar(20) NOT NULL DEFAULT 'text',
  body text DEFAULT NULL,
  footer varchar(60) DEFAULT NULL,
  media_url varchar(500) DEFAULT NULL,
  list_button_text varchar(20) DEFAULT NULL,
  webhook_url varchar(500) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ai_instructions text DEFAULT NULL,
  ai_knowledge mediumtext DEFAULT NULL,
  ai_history int(11) NOT NULL DEFAULT 8,
  ai_source_id char(36) DEFAULT NULL,
  is_fallback tinyint(1) NOT NULL DEFAULT 0,
  cond_join enum('and','or') NOT NULL DEFAULT 'and',
  switch_field varchar(60) NOT NULL DEFAULT 'pesan',
  media_filename varchar(255) DEFAULT NULL,
  input_type varchar(20) NOT NULL DEFAULT 'text',
  var_name varchar(40) DEFAULT NULL,
  var_value varchar(1000) DEFAULT NULL,
  error_text varchar(500) DEFAULT NULL,
  max_try int(11) NOT NULL DEFAULT 3,
  timeout_minutes int(11) NOT NULL DEFAULT 0,
  delay_seconds int(11) NOT NULL DEFAULT 3,
  label_name varchar(40) DEFAULT NULL,
  label_op varchar(10) NOT NULL DEFAULT 'add',
  form_name varchar(60) DEFAULT NULL,
  color varchar(10) NOT NULL DEFAULT 'yellow',
  PRIMARY KEY (id),
  KEY idx_botnode_bot (bot_id),
  KEY fk_botnode_source (ai_source_id),
  CONSTRAINT bot_nodes_ibfk_1 FOREIGN KEY (bot_id) REFERENCES bots (id) ON DELETE CASCADE,
  CONSTRAINT fk_botnode_source FOREIGN KEY (ai_source_id) REFERENCES data_sources (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_contacts (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  contact_key varchar(100) NOT NULL,
  contact_name varchar(100) DEFAULT NULL,
  mode enum('bot','ai','human') NOT NULL DEFAULT 'bot',
  node_id char(36) DEFAULT NULL,
  miss_count int(11) NOT NULL DEFAULT 0,
  needs_cs tinyint(1) NOT NULL DEFAULT 0,
  handoff_reason varchar(40) DEFAULT NULL,
  assigned_to char(36) DEFAULT NULL,
  human_since datetime DEFAULT NULL,
  timeout_at datetime DEFAULT NULL,
  timeout_count int(11) NOT NULL DEFAULT 0,
  last_activity_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_botcontact (device_id,contact_key),
  KEY node_id (node_id),
  KEY assigned_to (assigned_to),
  KEY idx_botcontact_user (user_id,needs_cs),
  KEY idx_botcontact_timeout (timeout_at),
  CONSTRAINT bot_contacts_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT bot_contacts_ibfk_2 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE,
  CONSTRAINT bot_contacts_ibfk_3 FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE SET NULL,
  CONSTRAINT bot_contacts_ibfk_4 FOREIGN KEY (assigned_to) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_edges (
  id char(36) NOT NULL,
  bot_id char(36) NOT NULL,
  from_node_id char(36) NOT NULL,
  to_node_id char(36) NOT NULL,
  match_type varchar(20) NOT NULL DEFAULT 'any',
  match_value varchar(500) DEFAULT NULL,
  sort_order int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY to_node_id (to_node_id),
  KEY idx_botedge_from (from_node_id,sort_order),
  KEY idx_botedge_bot (bot_id),
  CONSTRAINT bot_edges_ibfk_1 FOREIGN KEY (bot_id) REFERENCES bots (id) ON DELETE CASCADE,
  CONSTRAINT bot_edges_ibfk_2 FOREIGN KEY (from_node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE,
  CONSTRAINT bot_edges_ibfk_3 FOREIGN KEY (to_node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_node_conditions (
  id char(36) NOT NULL,
  node_id char(36) NOT NULL,
  sort_order int(11) NOT NULL DEFAULT 0,
  field varchar(60) NOT NULL DEFAULT 'pesan',
  operator varchar(20) NOT NULL DEFAULT 'equals',
  value varchar(255) DEFAULT NULL,
  label varchar(60) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_botcond_node (node_id,sort_order),
  CONSTRAINT bot_node_conditions_ibfk_1 FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_node_options (
  id char(36) NOT NULL,
  node_id char(36) NOT NULL,
  kind enum('button','row') NOT NULL DEFAULT 'button',
  sort_order int(11) NOT NULL DEFAULT 0,
  label varchar(24) NOT NULL,
  value varchar(100) NOT NULL,
  description varchar(72) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_botopt_node (node_id,sort_order),
  CONSTRAINT bot_node_options_ibfk_1 FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_test_numbers (
  id char(36) NOT NULL,
  bot_id char(36) NOT NULL,
  phone varchar(20) NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bot_test_phone (bot_id,phone),
  CONSTRAINT bot_test_numbers_ibfk_1 FOREIGN KEY (bot_id) REFERENCES bots (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_node_hours (
  id char(36) NOT NULL,
  node_id char(36) NOT NULL,
  day_of_week tinyint(4) NOT NULL,
  open_time char(5) NOT NULL,
  close_time char(5) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_bothours_node (node_id),
  CONSTRAINT fk_bothours_node FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_node_holidays (
  id char(36) NOT NULL,
  node_id char(36) NOT NULL,
  holiday_date char(10) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_bothol_node (node_id),
  CONSTRAINT fk_bothol_node FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_node_stats (
  node_id char(36) NOT NULL,
  stat_date date NOT NULL,
  visits int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id,stat_date),
  CONSTRAINT fk_botstat_node FOREIGN KEY (node_id) REFERENCES bot_nodes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contacts (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  contact_key varchar(100) NOT NULL,
  name varchar(100) DEFAULT NULL,
  note varchar(1000) DEFAULT NULL,
  opted_out tinyint(1) NOT NULL DEFAULT 0,
  opted_out_at datetime DEFAULT NULL,
  last_message_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contact (user_id,contact_key),
  KEY idx_contact_last (user_id,last_message_at),
  CONSTRAINT fk_contact_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contact_fields (
  id char(36) NOT NULL,
  contact_id char(36) NOT NULL,
  field_key varchar(40) NOT NULL,
  field_value varchar(1000) DEFAULT NULL,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contact_field (contact_id,field_key),
  CONSTRAINT fk_cfield_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS labels (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  name varchar(40) NOT NULL,
  color varchar(10) NOT NULL DEFAULT 'green',
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_label (user_id,name),
  CONSTRAINT fk_label_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contact_labels (
  contact_id char(36) NOT NULL,
  label_id char(36) NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (contact_id,label_id),
  KEY idx_clabel_label (label_id),
  CONSTRAINT fk_clabel_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE CASCADE,
  CONSTRAINT fk_clabel_label FOREIGN KEY (label_id) REFERENCES labels (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS optout_settings (
  user_id char(36) NOT NULL,
  is_enabled tinyint(1) NOT NULL DEFAULT 1,
  stop_words varchar(200) NOT NULL,
  stop_reply varchar(500) DEFAULT NULL,
  start_words varchar(200) NOT NULL,
  start_reply varchar(500) DEFAULT NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_optout_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS form_entries (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  device_id char(36) DEFAULT NULL,
  form_name varchar(60) NOT NULL,
  ticket_no varchar(20) NOT NULL,
  contact_key varchar(100) NOT NULL,
  contact_name varchar(100) DEFAULT NULL,
  status enum('new','process','done','rejected') NOT NULL DEFAULT 'new',
  note varchar(500) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_entry_ticket (user_id,ticket_no),
  KEY idx_entry_list (user_id,form_name,created_at),
  CONSTRAINT fk_entry_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_entry_device FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS form_entry_fields (
  id char(36) NOT NULL,
  entry_id char(36) NOT NULL,
  sort_order int(11) NOT NULL DEFAULT 0,
  field_key varchar(40) NOT NULL,
  field_value varchar(1000) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_efield_entry (entry_id,sort_order),
  CONSTRAINT fk_efield_entry FOREIGN KEY (entry_id) REFERENCES form_entries (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS broadcasts (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  name varchar(100) NOT NULL,
  message_type enum('text','image','video','document') NOT NULL DEFAULT 'text',
  message_text text DEFAULT NULL,
  media_url varchar(500) DEFAULT NULL,
  media_filename varchar(255) DEFAULT NULL,
  scheduled_at datetime DEFAULT NULL,
  status enum('draft','scheduled','running','done','cancelled') NOT NULL DEFAULT 'draft',
  started_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY user_id (user_id),
  KEY device_id (device_id),
  KEY idx_bc_status (status,scheduled_at),
  CONSTRAINT broadcasts_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT broadcasts_ibfk_2 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id char(36) NOT NULL,
  broadcast_id char(36) NOT NULL,
  phone_number varchar(20) NOT NULL,
  status enum('pending','queued','failed') NOT NULL DEFAULT 'pending',
  message_id char(36) DEFAULT NULL,
  error_message varchar(255) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_br_status (broadcast_id,status),
  CONSTRAINT broadcast_recipients_ibfk_1 FOREIGN KEY (broadcast_id) REFERENCES broadcasts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS daily_usage (
  device_id char(36) NOT NULL,
  usage_date date NOT NULL,
  messages_sent int(11) NOT NULL DEFAULT 0,
  messages_received int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id,usage_date),
  CONSTRAINT daily_usage_ibfk_1 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS messages (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  direction enum('out','in') NOT NULL,
  remote_jid varchar(100) NOT NULL,
  remote_phone varchar(20) DEFAULT NULL,
  sender_jid varchar(100) DEFAULT NULL,
  sender_name varchar(100) DEFAULT NULL,
  message_type enum('text','image','video','document','audio','sticker','location','buttons','list','button_reply','list_reply','poll','other') NOT NULL DEFAULT 'text',
  body text DEFAULT NULL,
  footer varchar(60) DEFAULT NULL,
  media_url varchar(500) DEFAULT NULL,
  media_mime varchar(100) DEFAULT NULL,
  media_filename varchar(255) DEFAULT NULL,
  is_voice_note tinyint(1) NOT NULL DEFAULT 0,
  latitude decimal(10,7) DEFAULT NULL,
  longitude decimal(10,7) DEFAULT NULL,
  location_name varchar(100) DEFAULT NULL,
  link_preview tinyint(1) NOT NULL DEFAULT 1,
  list_button_text varchar(20) DEFAULT NULL,
  reply_button_id varchar(100) DEFAULT NULL,
  used_fallback tinyint(1) NOT NULL DEFAULT 0,
  wa_message_id varchar(100) DEFAULT NULL,
  status enum('queued','sending','sent','delivered','read','played','failed','received') NOT NULL DEFAULT 'queued',
  source enum('dashboard','api','broadcast','auto_reply','incoming','bot') NOT NULL,
  is_read_by_us tinyint(1) NOT NULL DEFAULT 0,
  error_message varchar(255) DEFAULT NULL,
  sent_at datetime DEFAULT NULL,
  delivered_at datetime DEFAULT NULL,
  read_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_by char(36) DEFAULT NULL,
  poll_multi tinyint(1) NOT NULL DEFAULT 0,
  deleted_at datetime DEFAULT NULL,
  priority tinyint(1) NOT NULL DEFAULT 0,
  seq bigint(20) NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (id),
  UNIQUE KEY uq_messages_seq (seq),
  KEY idx_msg_user_created (user_id,created_at),
  KEY idx_msg_device_created (device_id,created_at),
  KEY idx_msg_queue (device_id,direction,status),
  KEY idx_msg_wa_id (device_id,wa_message_id),
  KEY idx_msg_chat_jid (device_id,remote_jid,created_at),
  KEY idx_msg_chat_phone (device_id,remote_phone,created_at),
  KEY fk_msg_sent_by (sent_by),
  KEY idx_msg_chat_out (device_id,remote_jid,direction,created_at),
  CONSTRAINT fk_msg_sent_by FOREIGN KEY (sent_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT messages_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT messages_ibfk_2 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_buttons (
  id char(36) NOT NULL,
  message_id char(36) NOT NULL,
  sort_order tinyint(4) NOT NULL DEFAULT 0,
  button_type enum('reply','url','copy','call') NOT NULL,
  label varchar(20) NOT NULL,
  value varchar(500) NOT NULL,
  PRIMARY KEY (id),
  KEY message_id (message_id),
  CONSTRAINT message_buttons_ibfk_1 FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_list_items (
  id char(36) NOT NULL,
  message_id char(36) NOT NULL,
  section_title varchar(24) NOT NULL,
  sort_order tinyint(4) NOT NULL DEFAULT 0,
  row_key varchar(100) NOT NULL,
  title varchar(24) NOT NULL,
  description varchar(72) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY message_id (message_id),
  CONSTRAINT message_list_items_ibfk_1 FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_poll_options (
  id char(36) NOT NULL,
  message_id char(36) NOT NULL,
  sort_order int(11) NOT NULL,
  label varchar(100) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_poll_msg (message_id,sort_order),
  CONSTRAINT message_poll_options_ibfk_1 FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_reactions (
  id char(36) NOT NULL,
  message_id char(36) NOT NULL,
  reactor_jid varchar(100) NOT NULL,
  from_me tinyint(1) NOT NULL DEFAULT 0,
  emoji varchar(16) NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_reaction (message_id,reactor_jid),
  CONSTRAINT message_reactions_ibfk_1 FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_status_events (
  id char(36) NOT NULL,
  message_id char(36) NOT NULL,
  status enum('sent','delivered','read','played','failed') NOT NULL,
  participant_jid varchar(100) NOT NULL DEFAULT '',
  event_at datetime NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_status_event (message_id,status,participant_jid),
  CONSTRAINT message_status_events_ibfk_1 FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  session_id varchar(128) COLLATE utf8mb4_bin NOT NULL,
  expires int(10) unsigned NOT NULL,
  data mediumtext COLLATE utf8mb4_bin DEFAULT NULL,
  PRIMARY KEY (session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id char(36) NOT NULL,
  user_id char(36) NOT NULL,
  code_hash char(64) NOT NULL,
  used_at datetime DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_recovery_user (user_id,code_hash),
  CONSTRAINT user_recovery_codes_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wa_auth_state (
  device_id char(36) NOT NULL,
  category varchar(50) NOT NULL,
  key_id varchar(255) NOT NULL,
  value longtext NOT NULL,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (device_id,category,key_id),
  CONSTRAINT wa_auth_state_ibfk_1 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhooks (
  id char(36) NOT NULL,
  device_id char(36) NOT NULL,
  url varchar(500) NOT NULL,
  secret varchar(100) NOT NULL,
  on_message_in tinyint(1) NOT NULL DEFAULT 1,
  on_message_status tinyint(1) NOT NULL DEFAULT 1,
  on_connection tinyint(1) NOT NULL DEFAULT 0,
  is_active tinyint(1) NOT NULL DEFAULT 1,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY device_id (device_id),
  CONSTRAINT webhooks_ibfk_1 FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhook_logs (
  id char(36) NOT NULL,
  webhook_id char(36) NOT NULL,
  event varchar(50) NOT NULL,
  http_status int(11) DEFAULT NULL,
  attempt int(11) NOT NULL DEFAULT 1,
  error_message varchar(255) DEFAULT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY webhook_id (webhook_id),
  KEY idx_wlog_created (created_at),
  CONSTRAINT webhook_logs_ibfk_1 FOREIGN KEY (webhook_id) REFERENCES webhooks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id varchar(100) NOT NULL,
  applied_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
