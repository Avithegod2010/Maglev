/**
 * The updater's audit trail, JS side. Pure. Every state change and notable result is sent to the native audit
 * (`recordUpdateEvent`, update/UpdateAudit.kt), which keeps the last 40 and prints them in the exported debug log.
 * Fields are state names and codes only: no addresses, no names. Native cleans them again.
 */
export type UpdateTrigger = 'tap' | 'auto' | 'restore' | 'worker' | 'notification' | 'system';

export const AUDIT_FIELD_MAX = 40;

/** A field as native stores it: at most 40 characters, letters, digits and `_ . : + > -` only. */
export function cleanAuditField(raw: unknown): string {
  return String(raw ?? '')
    .slice(0, AUDIT_FIELD_MAX)
    .replace(/[^A-Za-z0-9_.:+>-]/g, '_');
}

export function auditArgs(trigger: UpdateTrigger, event: string, from: string, to: string, code: string | null): [string, string, string, string, string | null] {
  return [cleanAuditField(trigger), cleanAuditField(event), cleanAuditField(from), cleanAuditField(to), code === null ? null : cleanAuditField(code)];
}
