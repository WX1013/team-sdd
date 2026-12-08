export type VerifyMode = 'normal' | 'hook' | 'ci';

export type AuditFinding = {
  severity?: 'error' | 'info';
  code: string;
  message: string;
  artifact: string;
  nextStep: string;
};

export type AuditResult = { ok: boolean; findings: AuditFinding[] };
