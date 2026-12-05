import { describe, expect, it } from 'vitest';
import { OVERALL_STATUS_RULES, decideOverallStatus, type OverallStatusInputs } from '../../src/factory/reporting/status.js';
import { OVERALL_STATUSES } from '../../src/types/index.js';

const passedAc = { status: 'passed', evidence: ['tests/a.test.js: "AC1: works"'] } as const;
const unverifiedAc = { status: 'unverified', evidence: [] } as const;
const failedAc = { status: 'failed', evidence: ['tests/a.test.js: "AC2: fails"'] } as const;

/** Everything succeeded; each test changes one thing. */
function inputs(overrides: Partial<{ [K in keyof OverallStatusInputs]: unknown }> = {}): OverallStatusInputs {
  return {
    ticketNeedsClarification: false,
    planning: { status: 'ready' },
    safety: { decision: 'allowed' },
    execution: { status: 'completed' },
    validation: { status: 'passed' },
    criteria: [passedAc, passedAc],
    ...overrides,
  } as OverallStatusInputs;
}

const decide = (overrides: Parameters<typeof inputs>[0] = {}) => decideOverallStatus(inputs(overrides));

describe('overall status precedence', () => {
  it('has one rule per precedence step, each mapping to a known status', () => {
    expect(OVERALL_STATUS_RULES.map((r) => r.id)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10', 'R11']);
    for (const rule of OVERALL_STATUS_RULES) expect(OVERALL_STATUSES).toContain(rule.status);
    // Only R10 can produce "completed".
    expect(OVERALL_STATUS_RULES.filter((r) => r.status === 'completed').map((r) => r.id)).toEqual(['R10']);
  });

  it('R10: completed only when execution completed, validation passed and every criterion passed with evidence', () => {
    expect(decide()).toMatchObject({ status: 'completed', rule: expect.stringMatching(/^R10:/) as unknown });
  });

  it('R1: a blocked safety decision wins over everything, even a passed validation', () => {
    expect(decide({ safety: { decision: 'blocked' } })).toMatchObject({ status: 'blocked', rule: expect.stringMatching(/^R1:/) as unknown });
  });

  it('R2: needs_clarification from the execution, or from the ticket/plan when nothing ran', () => {
    expect(decide({ execution: { status: 'needs_clarification' } }).status).toBe('needs_clarification');
    expect(decide({ execution: { status: 'not_executed' }, ticketNeedsClarification: true }).status).toBe('needs_clarification');
    expect(decide({ execution: { status: 'not_executed' }, planning: { status: 'needs_clarification' } }).status).toBe('needs_clarification');
  });

  it('R3: not executed or unavailable execution is not_verifiable, never completed', () => {
    expect(decide({ execution: { status: 'not_executed' } })).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R3:/) as unknown });
    expect(decide({ execution: { status: 'unavailable' } })).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R3:/) as unknown });
  });

  it('R4: a failed or cancelled execution is failed even if validation passed', () => {
    expect(decide({ execution: { status: 'failed' } })).toMatchObject({ status: 'failed', rule: expect.stringMatching(/^R4:/) as unknown });
    expect(decide({ execution: { status: 'cancelled' } }).status).toBe('failed');
  });

  it('R5: a blocked execution is blocked', () => {
    expect(decide({ execution: { status: 'blocked' } })).toMatchObject({ status: 'blocked', rule: expect.stringMatching(/^R5:/) as unknown });
  });

  it('R6: failed validation or any failed criterion is failed', () => {
    expect(decide({ validation: { status: 'failed' } })).toMatchObject({ status: 'failed', rule: expect.stringMatching(/^R6:/) as unknown });
    expect(decide({ validation: { status: 'partially_passed' }, criteria: [passedAc, failedAc] }).status).toBe('failed');
  });

  it('R7: missing, unavailable, blocked or cancelled validation is not_verifiable (missing validation is never success)', () => {
    for (const status of ['not_validated', 'unavailable', 'blocked', 'cancelled']) {
      expect(decide({ validation: { status } })).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R7:/) as unknown });
    }
  });

  it('R8: validation not_verifiable stays not_verifiable', () => {
    expect(decide({ validation: { status: 'not_verifiable' }, criteria: [unverifiedAc] })).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R8:/) as unknown });
  });

  it('R9: partial validation or partial execution is partially_completed', () => {
    expect(decide({ validation: { status: 'partially_passed' }, criteria: [passedAc, unverifiedAc] })).toMatchObject({
      status: 'partially_completed',
      reason: '1 of 2 acceptance criteria passed with evidence.',
    });
    expect(decide({ execution: { status: 'partially_completed' } }).status).toBe('partially_completed');
  });

  it('R11: a passed validation without criteria, or an unverified criterion, is not shown as completed', () => {
    expect(decide({ criteria: [] })).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R11:/) as unknown });
    expect(decide({ criteria: [passedAc, unverifiedAc] }).status).toBe('not_verifiable');
    // A "passed" criterion without evidence does not count.
    expect(decide({ criteria: [{ status: 'passed', evidence: [] }] }).status).toBe('not_verifiable');
  });

  it('never returns completed when safety, execution or validation did not succeed', () => {
    const safety = ['allowed', 'requires_review', 'blocked', 'not_recorded'];
    const execution = ['completed', 'partially_completed', 'failed', 'blocked', 'needs_clarification', 'cancelled', 'not_executed', 'unavailable'];
    const validation = ['passed', 'partially_passed', 'failed', 'not_verifiable', 'blocked', 'cancelled', 'not_validated', 'unavailable'];
    for (const s of safety) {
      for (const e of execution) {
        for (const v of validation) {
          const result = decide({ safety: { decision: s }, execution: { status: e }, validation: { status: v } });
          if (s === 'blocked' || e !== 'completed' || v !== 'passed') expect(result.status, `${s}/${e}/${v}`).not.toBe('completed');
        }
      }
    }
  });
});
