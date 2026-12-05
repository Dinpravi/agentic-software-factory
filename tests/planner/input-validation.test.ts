import { describe, expect, it } from 'vitest';
import {
  describePlannerError,
  invalidInput,
  invalidPlan,
  providerFailed,
} from '../../src/factory/planner/errors.js';
import { PLANNABLE_TICKET_STATUSES, validatePlannerInput } from '../../src/factory/planner/input-validation.js';
import { makeTicket } from '../support/tickets.js';

describe('validatePlannerInput', () => {
  it('accepts a valid ticket from the ingestion module unchanged', () => {
    const ticket = makeTicket();
    expect(validatePlannerInput(ticket)).toEqual({ ok: true, value: ticket });
  });

  it('accepts a ticket read back from JSON', () => {
    const ticket = JSON.parse(JSON.stringify(makeTicket())) as unknown;
    expect(validatePlannerInput(ticket).ok).toBe(true);
  });

  it('reports every ticket problem using the ticket validator', () => {
    const result = validatePlannerInput({ ...makeTicket(), title: '', status: 'open', schemaVersion: 2 });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'Planner input is not a valid ticket.' } });
    const issuePaths = result.ok ? [] : (result.error.issues ?? []).map((i) => i.path);
    expect(issuePaths).toEqual(expect.arrayContaining(['title', 'status', 'schemaVersion']));
  });

  it.each([undefined, null, 'text', 7, []])('rejects %j', (value) => {
    expect(validatePlannerInput(value)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('rejects finished tickets only', () => {
    expect(PLANNABLE_TICKET_STATUSES).not.toContain('done');
    expect(validatePlannerInput(makeTicket({ status: 'done' }))).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
});

describe('planner errors', () => {
  it('builds errors with stable codes', () => {
    expect(invalidInput('bad')).toEqual({ code: 'invalid_input', message: 'bad' });
    expect(providerFailed('p', 'down', true)).toEqual({ code: 'provider_failed', message: 'Planner provider "p" failed: down', retryable: true });
    expect(invalidPlan('p', [{ path: 'summary', message: 'is required' }]).code).toBe('invalid_plan');
  });

  it('describes errors with their validation issues', () => {
    const text = describePlannerError(invalidPlan('p', [{ path: '', message: 'plan must be an object' }, { path: 'steps', message: 'must be an array' }]));
    expect(text).toBe('Planner provider "p" returned a malformed plan; it was rejected.\n(root): plan must be an object\nsteps: must be an array');
  });

  it('does not suggest retrying when it would not help', () => {
    expect(describePlannerError(providerFailed('p', 'refused', false))).not.toMatch(/Retrying/);
  });
});
