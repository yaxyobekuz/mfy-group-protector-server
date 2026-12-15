ALTER TABLE group_signals ADD COLUMN utility_kind TEXT;
CREATE INDEX group_signals_chat_id_utility_kind_sent_at_idx ON group_signals(chat_id,utility_kind,sent_at);
ALTER TABLE issues ADD COLUMN operator_task TEXT, ADD COLUMN operator_token TEXT, ADD COLUMN operator_reason TEXT,
 ADD COLUMN operator_requester TEXT, ADD COLUMN operator_target_id TEXT, ADD COLUMN operator_requested_at TIMESTAMP(3);
CREATE INDEX issues_operator_task_operator_requested_at_idx ON issues(operator_task,operator_requested_at);
CREATE TABLE utility_reports(
 id TEXT PRIMARY KEY, signal_id TEXT NOT NULL REFERENCES group_signals(id) ON DELETE CASCADE ON UPDATE CASCADE,
 chat_id TEXT NOT NULL, message_id TEXT NOT NULL, domain TEXT NOT NULL, sender_tg_id TEXT,
 text TEXT NOT NULL, sent_at TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX utility_reports_chat_id_message_id_domain_key ON utility_reports(chat_id,message_id,domain);
CREATE INDEX utility_reports_signal_id_sent_at_idx ON utility_reports(signal_id,sent_at);
