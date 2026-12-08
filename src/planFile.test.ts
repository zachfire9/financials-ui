import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presetExpenses } from './expenses'
import type { FinancialItem } from './financialItemsApi'
import { defaultGapWithdrawal, defaultPeople } from './household'
import { emptyMortgage } from './mortgage'
import {
  buildPlanFile,
  parsePlanFile,
  restoredProjectionRequest,
  type PlanFile,
  type PlanFileSource,
  type PlanFormState,
  type RestoredPlan,
} from './planFile'
import { buildProjectionRequest, type ProjectionBuildInput } from './projectionRequest'

const exportedAt = '2026-06-01T00:00:00.000Z'

function item(overrides: Partial<FinancialItem> = {}): FinancialItem {
  return {
    id: 'session-item-1',
    name: 'Brokerage',
    amountCents: 1_000_000,
    currency: 'USD',
    annualReturnRateBasisPoints: 700,
    annualContributionCents: 0,
    inflateAnnualContribution: false,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  }
}

function source(overrides: Partial<PlanFileSource> = {}): PlanFileSource {
  return {
    items: [item()],
    savingYears: '10',
    drawdownYears: '0',
    annualWithdrawal: '0.00',
    withdrawalInflationRate: '3.00',
    householdPlan: false,
    people: defaultPeople.map((person) => ({ ...person })),
    gapWithdrawal: defaultGapWithdrawal,
    itemizeExpenses: false,
    expenses: presetExpenses(''),
    mortgageEnabled: false,
    mortgage: { ...emptyMortgage },
    lastSessionItemNumber: 1,
    ...overrides,
  }
}

function requestFrom(state: PlanFormState, items: FinancialItem[], includeItems = true) {
  const input: ProjectionBuildInput = {
    values: {
      savingYears: state.savingYears,
      drawdownYears: state.drawdownYears,
      annualWithdrawal: state.annualWithdrawal,
      withdrawalInflationRate: state.withdrawalInflationRate,
      gapWithdrawal: state.gapWithdrawal,
    },
    people: state.householdPlan ? state.people : null,
    itemizeExpenses: state.itemizeExpenses,
    expenses: state.expenses,
    mortgageEnabled: state.mortgageEnabled,
    mortgage: state.mortgage,
    currency: items[0]?.currency ?? 'USD',
    items,
    includeItems,
  }
  return buildProjectionRequest(input)
}

function restoredRequest(restored: RestoredPlan) {
  const request = restoredProjectionRequest(restored)
  expect(request).not.toBeNull()
  return request
}

describe('buildProjectionRequest', () => {
  it('builds the single-person request the calculate button posts', () => {
    const built = requestFrom(source({ savingYears: '20', drawdownYears: '30', annualWithdrawal: '70,000', withdrawalInflationRate: '3' }), [
      item(),
    ])

    expect(built.errors).toEqual({})
    expect(built.request).toEqual({
      savingYears: 20,
      drawdownYears: 30,
      annualWithdrawalCents: 7_000_000,
      annualWithdrawalInflationRateBasisPoints: 300,
      items: [
        {
          id: 'session-item-1',
          name: 'Brokerage',
          amountCents: 1_000_000,
          currency: 'USD',
          annualReturnRateBasisPoints: 700,
          annualContributionCents: 0,
          inflateAnnualContribution: false,
          sortOrder: 0,
        },
      ],
    })
  })

  it('builds the household request without a single savingYears field', () => {
    const state = source({
      savingYears: '12',
      householdPlan: true,
      people: [
        { id: 'person-1', name: ' Alex ', savingYears: '18' },
        { id: 'person-2', name: 'Sam', savingYears: '13' },
      ],
      gapWithdrawal: '30,000',
      drawdownYears: '25',
      annualWithdrawal: '80,000',
      withdrawalInflationRate: '3',
    })
    const built = requestFrom(state, state.items)

    expect(built.request).toEqual(
      expect.objectContaining({
        drawdownYears: 25,
        annualWithdrawalCents: 8_000_000,
        annualWithdrawalInflationRateBasisPoints: 300,
        gapAnnualWithdrawalCents: 3_000_000,
        people: [
          { id: 'person-1', name: 'Alex', savingYears: 18 },
          { id: 'person-2', name: 'Sam', savingYears: 13 },
        ],
      }),
    )
    expect(built.request?.savingYears).toBeUndefined()
    expect(built.request?.gapAnnualWithdrawalCents).toBe(3_000_000)
  })

  it('sends itemized expenses instead of the single withdrawal, and a mortgage when it is on', () => {
    const state = source({
      drawdownYears: '25',
      annualWithdrawal: '40,000',
      itemizeExpenses: true,
      expenses: [
        { id: 'expense-1', name: 'Housing', amount: '24,000', inflationRate: '', fromYear: '', toYear: '' },
        { id: 'expense-2', name: 'Healthcare', amount: '8,000', inflationRate: '5', fromYear: '', toYear: '4' },
      ],
      mortgageEnabled: true,
      mortgage: { balance: '180,000', rate: '6.5', payment: '1,400' },
    })
    const built = requestFrom(state, state.items)

    expect(built.request?.annualWithdrawalCents).toBe(0)
    expect(built.request?.expenses).toEqual([
      { id: 'expense-1', name: 'Housing', annualAmountCents: 2_400_000 },
      { id: 'expense-2', name: 'Healthcare', annualAmountCents: 800_000, inflationRateBasisPoints: 500, toYear: 4 },
    ])
    expect(built.request?.mortgage).toEqual({
      balanceCents: 18_000_000,
      annualRateBasisPoints: 650,
      monthlyPaymentCents: 140_000,
    })
  })

  it('leaves a turned-off mortgage and the accounts out of the request when asked', () => {
    const state = source({
      mortgage: { balance: '180,000', rate: '6.5', payment: '1,400' },
    })
    const posted = requestFrom(state, state.items, false)

    expect(posted.request?.mortgage).toBeUndefined()
    expect(posted.request?.items).toBeUndefined()
    expect(posted.mortgageErrors).toEqual({})
  })

  it('returns field errors and no request when the settings cannot be calculated', () => {
    const built = requestFrom(source({ drawdownYears: '50', annualWithdrawal: '0.00' }), [item()])

    expect(built.request).toBeNull()
    expect(built.errors.annualWithdrawal).toMatch(/withdraw/i)
  })
})

describe('plan file', () => {
  it('round-trips the form and the projection request, including values the request omits', () => {
    const state = source({
      savingYears: '12',
      drawdownYears: '',
      annualWithdrawal: '1,000',
      withdrawalInflationRate: '3',
      mortgage: { balance: '180,000', rate: '6.5', payment: '1,400' },
      items: [
        item({ ownerId: 'person-1', withdrawalPriority: 1, withdrawalAvailableAfterYear: 5, drawdownAnnualReturnRateBasisPoints: 400 }),
      ],
    })

    const built = buildPlanFile(state, exportedAt)
    expect(built.file?.schemaVersion).toBe(2)
    expect(built.file?.plan.mortgage).toBeUndefined()
    expect(built.file?.plan.drawdownYears).toBe(0)
    expect(built.file?.plan.annualWithdrawalCents).toBe(100_000)
    expect(built.file?.plan.items?.[0]).toEqual(
      expect.objectContaining({
        ownerId: 'person-1',
        withdrawalPriority: 1,
        withdrawalAvailableAfterYear: 5,
        drawdownAnnualReturnRateBasisPoints: 400,
      }),
    )
    expect(built.file?.plan.items?.[0]).not.toHaveProperty('createdAt')

    const parsed = parsePlanFile(built.file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.restored.form).toEqual({
      savingYears: '12',
      drawdownYears: '',
      annualWithdrawal: '1,000',
      withdrawalInflationRate: '3',
      householdPlan: false,
      people: state.people,
      gapWithdrawal: defaultGapWithdrawal,
      itemizeExpenses: false,
      expenses: state.expenses,
      mortgageEnabled: false,
      mortgage: { balance: '180,000', rate: '6.5', payment: '1,400' },
    })
    expect(parsed.restored.items).toEqual(state.items)
    expect(parsed.restored.lastSessionItemNumber).toBe(1)
    expect(restoredRequest(parsed.restored)).toEqual(built.file?.plan)
  })

  it('round-trips a household plan with expenses and a mortgage', () => {
    const state = source({
      savingYears: '12',
      householdPlan: true,
      people: [
        { id: 'person-1', name: 'Alex', savingYears: '18' },
        { id: 'person-2', name: 'Sam', savingYears: '13' },
      ],
      gapWithdrawal: '30,000',
      drawdownYears: '25',
      annualWithdrawal: '40,000',
      withdrawalInflationRate: '3',
      itemizeExpenses: true,
      expenses: [
        { id: 'expense-1', name: 'Housing', amount: '24,000', inflationRate: '', fromYear: '', toYear: '' },
        { id: 'expense-2', name: 'Healthcare', amount: '8,000', inflationRate: '5', fromYear: '', toYear: '4' },
      ],
      mortgageEnabled: true,
      mortgage: { balance: '180,000', rate: '6.5', payment: '1,400' },
      items: [item({ ownerId: 'person-1' }), item({ id: 'session-item-2', name: 'Savings', sortOrder: 1, withdrawalPriority: 3 })],
      lastSessionItemNumber: 4,
    })

    const built = buildPlanFile(state, exportedAt)
    expect(built.file?.plan.savingYears).toBeUndefined()
    expect(built.file?.plan.people).toHaveLength(2)
    expect(built.file?.plan.expenses).toHaveLength(2)
    expect(built.file?.plan.mortgage?.monthlyPaymentCents).toBe(140_000)

    const parsed = parsePlanFile(built.file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.restored.form).toEqual({
      savingYears: state.savingYears,
      drawdownYears: state.drawdownYears,
      annualWithdrawal: state.annualWithdrawal,
      withdrawalInflationRate: state.withdrawalInflationRate,
      householdPlan: true,
      people: state.people,
      gapWithdrawal: state.gapWithdrawal,
      itemizeExpenses: true,
      expenses: state.expenses,
      mortgageEnabled: true,
      mortgage: state.mortgage,
    })
    expect(parsed.restored.lastSessionItemNumber).toBe(4)
    expect(restoredRequest(parsed.restored)).toEqual(built.file?.plan)
  })

  it('rebuilds the same request from plan alone when ui is missing', () => {
    const state = source({
      householdPlan: true,
      people: [
        { id: 'person-1', name: 'Alex', savingYears: '18' },
        { id: 'person-2', name: 'Sam', savingYears: '13' },
      ],
      gapWithdrawal: '30,000',
      drawdownYears: '25',
      annualWithdrawal: '80,000',
      withdrawalInflationRate: '3',
      savingYears: '12',
    })
    const file = buildPlanFile(state, exportedAt).file as PlanFile
    const { ui: _ui, ...withoutUi } = file

    const parsed = parsePlanFile(withoutUi)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.restored.form.householdPlan).toBe(true)
    expect(parsed.restored.form.people).toEqual([
      { id: 'person-1', name: 'Alex', savingYears: '18' },
      { id: 'person-2', name: 'Sam', savingYears: '13' },
    ])
    expect(parsed.restored.form.gapWithdrawal).toBe('30000.00')
    expect(parsed.restored.form.savingYears).toBe('10')
    expect(restoredRequest(parsed.restored)).toEqual(file.plan)
  })

  it('prefers the plan when ui disagrees with it', () => {
    const file = buildPlanFile(source({ annualWithdrawal: '5,000', drawdownYears: '20' }), exportedAt).file as PlanFile
    file.ui = { ...file.ui!, annualWithdrawal: '1' }

    const parsed = parsePlanFile(file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.restored.form.annualWithdrawal).toBe('5000.00')
    expect(restoredRequest(parsed.restored)?.annualWithdrawalCents).toBe(500_000)
  })

  it('assigns fresh ids to missing and duplicate accounts and keeps the id counter above them', () => {
    const brokerage = item()
    const file = buildPlanFile(source(), exportedAt).file as PlanFile
    file.plan.items = [
      { ...file.plan.items![0], id: 'session-item-2', name: 'Imported first' },
      { ...file.plan.items![0], id: '', name: 'Imported missing ID' },
      { ...file.plan.items![0], id: 'session-item-2', name: 'Imported duplicate ID' },
      { ...file.plan.items![0], id: 'item_000009', name: 'Imported API item' },
    ]
    delete file.ui

    const parsed = parsePlanFile(file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.restored.items.map((entry) => [entry.name, entry.id])).toEqual([
      ['Imported first', 'session-item-2'],
      ['Imported missing ID', 'session-item-3'],
      ['Imported duplicate ID', 'session-item-4'],
      ['Imported API item', 'item_000009'],
    ])
    expect(parsed.restored.lastSessionItemNumber).toBe(4)
    expect(parsed.restored.items[0].createdAt).toBe(exportedAt)
    expect(brokerage.id).toBe('session-item-1')
  })

  it('rejects other schema versions, invalid JSON shapes, and bad accounts without a restored plan', () => {
    expect(parsePlanFile({ schemaVersion: 1, exportedAt, items: [] })).toEqual({
      ok: false,
      error: expect.stringMatching(/schema version 1/),
    })
    expect(parsePlanFile({ schemaVersion: 3, exportedAt, plan: { items: [] } }).ok).toBe(false)
    expect(parsePlanFile(null)).toEqual({ ok: false, error: 'This file isn’t a plan.' })
    expect(parsePlanFile({ schemaVersion: 2, exportedAt, plan: { items: [], years: 30 } })).toEqual({
      ok: false,
      error: 'The plan has an unexpected field, "years".',
    })

    const broken = buildPlanFile(source(), exportedAt).file as PlanFile
    broken.plan.items = [{ ...broken.plan.items![0], currency: 'US', amountCents: -1 }]
    const parsed = parsePlanFile(broken)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.error).toMatch(/currency must be a 3-letter code/)
    expect(parsed.error).toMatch(/amountCents/)
  })

  it('loads the sample plan and rebuilds the same projection request', () => {
    const file = JSON.parse(readFileSync(join(process.cwd(), 'examples/sample-plan.json'), 'utf8')) as PlanFile
    const parsed = parsePlanFile(file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.restored.form.householdPlan).toBe(true)
    expect(parsed.restored.form.savingYears).toBe('12')
    expect(parsed.restored.form.gapWithdrawal).toBe('30,000')
    expect(parsed.restored.form.itemizeExpenses).toBe(true)
    expect(parsed.restored.form.mortgage).toEqual({ balance: '180,000', rate: '6.5', payment: '1,400' })
    expect(parsed.restored.form.annualWithdrawal).toBe('40,000')
    expect(restoredRequest(parsed.restored)).toEqual(file.plan)
  })
})
