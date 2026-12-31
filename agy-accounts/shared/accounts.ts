import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const quotaWindowSchema = z.object({
  id: z.enum(["5h", "weekly"]),
  label: z.string(),
  usedPct: z.number().min(0).max(100).nullable(),
  remainingPct: z.number().min(0).max(100).nullable(),
  resetsAt: z.string().nullable(),
  disabled: z.boolean(),
});

export const quotaPoolSchema = z.object({
  id: z.enum(["gemini", "3p"]),
  label: z.string(),
  windows: z.array(quotaWindowSchema),
});

export const accountSchema = z.object({
  number: z.number().int().positive(),
  email: z.string(),
  alias: z.string().nullable(),
  active: z.boolean(),
  disabled: z.boolean(),
  quarantined: z.boolean(),
  quarantineReason: z.string().nullable(),
  usageStatus: z.enum(["ok", "expired", "no-token", "error", "unknown"]),
  usageError: z.string().nullable(),
  planLabel: z.string().nullable(),
  pools: z.array(quotaPoolSchema),
  checkedAt: z.string().nullable(),
});

export const runningInstanceSchema = z.object({
  pid: z.number().int(),
  mode: z.string(),
  cwd: z.string(),
  accountNumber: z.number().int().nullable(),
});

export const accountsPayloadSchema = z.object({
  available: z.boolean(),
  installHint: z.string().nullable(),
  error: z.string().nullable(),
  backend: z.string().nullable(),
  activeNumber: z.number().int().nullable(),
  accounts: z.array(accountSchema),
  runningInstances: z.array(runningInstanceSchema),
  fetchedAt: z.string(),
  refreshedAt: z.string().nullable(),
});

export type QuotaWindow = z.infer<typeof quotaWindowSchema>;
export type QuotaPool = z.infer<typeof quotaPoolSchema>;
export type AccountView = z.infer<typeof accountSchema>;
export type RunningInstanceView = z.infer<typeof runningInstanceSchema>;
export type AccountsPayload = z.infer<typeof accountsPayloadSchema>;

export const listAccountsRpc = defineRpc({
  name: "agy.accounts.list",
  input: z.object({ refresh: z.boolean().optional() }),
  output: accountsPayloadSchema,
});

export const switchAccountRpc = defineRpc({
  name: "agy.accounts.switch",
  input: z.object({ number: z.number().int().positive() }),
  output: z.object({
    ok: z.boolean(),
    started: z.boolean(),
    message: z.string(),
  }),
});

export const switchStatusSchema = z.object({
  status: z.enum(["idle", "running", "success", "error"]),
  number: z.number().int().positive().nullable(),
  stage: z.string(),
  message: z.string(),
  updatedAt: z.string().nullable(),
});

export type SwitchStatus = z.infer<typeof switchStatusSchema>;

export const switchStatusRpc = defineRpc({
  name: "agy.accounts.switch-status",
  input: z.object({}),
  output: switchStatusSchema,
});

export const loginCommandRpc = defineRpc({
  name: "agy.accounts.login-command",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    command: z.string().nullable(),
    args: z.array(z.string()),
    message: z.string().nullable(),
    node: z.string().nullable(),
  }),
});

export const addAccountRpc = defineRpc({
  name: "agy.accounts.add",
  input: z.object({
    slot: z.number().int().positive().optional(),
    expectedEmail: z.string().optional(),
    restoreActive: z.number().int().positive().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    payload: accountsPayloadSchema,
  }),
});

export const removeAccountRpc = defineRpc({
  name: "agy.accounts.remove",
  input: z.object({ number: z.number().int().positive() }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    payload: accountsPayloadSchema,
  }),
});

export function accountDisplayName(account: AccountView): string {
  return account.alias !== null && account.alias !== "" ? account.alias : account.email;
}

export function worstUsedPct(account: AccountView): number | null {
  let worst: number | null = null;
  for (const pool of account.pools) {
    for (const window of pool.windows) {
      if (window.disabled) continue;
      if (window.usedPct === null) continue;
      worst = worst === null ? window.usedPct : Math.max(worst, window.usedPct);
    }
  }
  return worst;
}
