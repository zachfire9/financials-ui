// The JSON file behind Export JSON / Import JSON. schemaVersion 2 replaces the
// accounts-only backup. `plan` is the POST /projections body; `ui` holds form
// state the request doesn't, such as a mortgage section that's filled in but
// turned off. financials-mcp reads `plan` and ignores the rest of the file.

import { presetExpenses, type ExpenseForm } from './expenses'
import { basisPointsToInput, centsToInput, pluralize } from './format'
import type { FinancialItem, FinancialItemsBackup, ProjectionExpense, ProjectionMortgage, ProjectionPerson, ProjectionRequest } from './financialItemsApi'
import { defaultGapWithdrawal, defaultPeople, type PersonForm } from './household'
import { importedItemProblems } from './itemValidation'
import { emptyMortgage, type MortgageForm } from './mortgage'
import { buildProjectionRequest, type ProjectionBuildResult, type ProjectionFormValues } from './projectionRequest'
import { assignItemIds, highestSessionItemNumber } from './sessionIds'

export const planFileSchemaVersion = 2

export type PlanFormState = {
  savingYears: string
  drawdownYears: string
  annualWithdrawal: string
  withdrawalInflationRate: string
  householdPlan: boolean
  people: PersonForm[]
  gapWithdrawal: string
  itemizeExpenses: boolean
  expenses: ExpenseForm[]
  mortgageEnabled: boolean
  mortgage: MortgageForm
}

export type PlanFileUi = PlanFormState & {
  itemTimestamps?: Record<string, { createdAt: string; updatedAt: string }>
  lastSessionItemNumber?: number
}

export type PlanFile = {
  schemaVersion: typeof planFileSchemaVersion
  exportedAt: string
  plan: ProjectionRequest
  ui?: PlanFileUi
}

export type PlanFileSource = PlanFormState & {
  items: FinancialItem[]
  lastSessionItemNumber: number
}

export type PlanFileBuild = ProjectionBuildResult & {
  file: PlanFile | null
}

export type RestoredPlan = {
  items: FinancialItem[]
  form: PlanFormState
  lastSessionItemNumber: number
}

export type ParsedPlanFile = { ok: true; restored: RestoredPlan; plan: ProjectionRequest } | { ok: false; error: string }

const planFields = new Set([
  'savingYears',
  'drawdownYears',
  'annualWithdrawalCents',
  'annualWithdrawalInflationRateBasisPoints',
  'people',
  'gapAnnualWithdrawalCents',
  'expenses',
  'mortgage',
  'items',
])

const itemFields = new Set([
  'id',
  'name',
  'amountCents',
  'currency',
  'annualReturnRateBasisPoints',
  'drawdownAnnualReturnRateBasisPoints',
  'annualContributionCents',
  'inflateAnnualContribution',
  'ownerId',
  'withdrawalPriority',
  'withdrawalAvailableAfterYear',
  'sortOrder',
])

const hiddenSavingYears = '10'

export function buildPlanFile(source: PlanFileSource, exportedAt: string): PlanFileBuild {
  const built = buildProjectionRequest({
    values: formValues(source),
    people: source.householdPlan ? source.people : null,
    itemizeExpenses: source.itemizeExpenses,
    expenses: source.expenses,
    mortgageEnabled: source.mortgageEnabled,
    mortgage: source.mortgage,
    currency: source.items[0]?.currency ?? 'USD',
    items: source.items,
    // The file always includes accounts, which is the request the deployed
    // (ephemeral) app posts. Persistent mode still omits them on Calculate
    // because the API loads the saved accounts.
    includeItems: true,
  })
  if (!built.request) {
    return { ...built, file: null }
  }

  const itemTimestamps: Record<string, { createdAt: string; updatedAt: string }> = {}
  for (const item of source.items) {
    itemTimestamps[item.id] = { createdAt: item.createdAt, updatedAt: item.updatedAt }
  }

  return {
    ...built,
    file: {
      schemaVersion: planFileSchemaVersion,
      exportedAt,
      plan: built.request,
      ui: {
        ...formState(source),
        itemTimestamps,
        lastSessionItemNumber: source.lastSessionItemNumber,
      },
    },
  }
}

export function parsePlanFile(value: unknown): ParsedPlanFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'This file isn’t a plan.' }
  }
  const record = value as Record<string, unknown>
  if (record.schemaVersion !== planFileSchemaVersion) {
    const version = typeof record.schemaVersion === 'number' ? String(record.schemaVersion) : 'unknown'
    return {
      ok: false,
      error: `This file uses schema version ${version}. This app reads schema version ${planFileSchemaVersion}, so export a new plan and import that file.`,
    }
  }
  if (typeof record.exportedAt !== 'string' || record.exportedAt.trim() === '' || Number.isNaN(Date.parse(record.exportedAt))) {
    return { ok: false, error: 'The file needs an exportedAt time.' }
  }
  if (!record.plan || typeof record.plan !== 'object' || Array.isArray(record.plan)) {
    return { ok: false, error: 'The file needs a plan.' }
  }

  const planRecord = record.plan as Record<string, unknown>
  const unexpected = Object.keys(planRecord).find((key) => !planFields.has(key))
  if (unexpected) {
    return { ok: false, error: `The plan has an unexpected field, "${unexpected}".` }
  }

  const shapeError = planShapeError(planRecord)
  if (shapeError) {
    return { ok: false, error: shapeError }
  }
  if (!Array.isArray(planRecord.items)) {
    return { ok: false, error: 'The plan needs an items list.' }
  }

  const itemProblems = planRecord.items.flatMap((item, index) => {
    const extra = unexpectedItemField(item)
    return extra ? [`Item ${index + 1} has an unexpected field, "${extra}".`] : importedItemProblems(item, index)
  })
  if (itemProblems.length > 0) {
    return { ok: false, error: summarizeProblems(itemProblems) }
  }

  const plan = planRecord as ProjectionRequest
  const ids = assignItemIds(planRecord.items as Array<{ id?: unknown }>)
  const timestamps = readTimestamps(record.ui)
  const items = (planRecord.items as Record<string, unknown>[]).map((item, index) =>
    financialItemFromPlanItem(item, ids[index], index, timestamps[ids[index]], record.exportedAt as string),
  )
  const uiForm = readUiForm(record.ui)
  const form = uiForm && formMatchesPlan(uiForm, items, plan) ? uiForm : deriveForm(plan)
  const counter = readCounter(record.ui)

  return {
    ok: true,
    plan,
    restored: {
      items,
      form,
      lastSessionItemNumber: Math.max(counter ?? 0, highestSessionItemNumber(items)),
    },
  }
}

// Persistent mode still saves accounts through the API's backup route, which
// speaks the older accounts-only file. The projection settings stay in the form.
export function restoredProjectionRequest(restored: RestoredPlan) {
  return buildProjectionRequest({
    values: formValues(restored.form),
    people: restored.form.householdPlan ? restored.form.people : null,
    itemizeExpenses: restored.form.itemizeExpenses,
    expenses: restored.form.expenses,
    mortgageEnabled: restored.form.mortgageEnabled,
    mortgage: restored.form.mortgage,
    currency: restored.items[0]?.currency ?? 'USD',
    items: restored.items,
    includeItems: true,
  }).request
}

export function itemsBackupForApi(items: FinancialItem[], exportedAt: string): FinancialItemsBackup {
  return { schemaVersion: 1, exportedAt, items }
}

function formValues(form: PlanFormState): ProjectionFormValues {
  return {
    savingYears: form.savingYears,
    drawdownYears: form.drawdownYears,
    annualWithdrawal: form.annualWithdrawal,
    withdrawalInflationRate: form.withdrawalInflationRate,
    gapWithdrawal: form.gapWithdrawal,
  }
}

function formState(form: PlanFormState): PlanFormState {
  return {
    savingYears: form.savingYears,
    drawdownYears: form.drawdownYears,
    annualWithdrawal: form.annualWithdrawal,
    withdrawalInflationRate: form.withdrawalInflationRate,
    householdPlan: form.householdPlan,
    people: form.people.map((person) => ({ ...person })),
    gapWithdrawal: form.gapWithdrawal,
    itemizeExpenses: form.itemizeExpenses,
    expenses: form.expenses.map((expense) => ({ ...expense })),
    mortgageEnabled: form.mortgageEnabled,
    mortgage: { ...form.mortgage },
  }
}

function formMatchesPlan(form: PlanFormState, items: FinancialItem[], plan: ProjectionRequest) {
  const built = buildProjectionRequest({
    values: formValues(form),
    people: form.householdPlan ? form.people : null,
    itemizeExpenses: form.itemizeExpenses,
    expenses: form.expenses,
    mortgageEnabled: form.mortgageEnabled,
    mortgage: form.mortgage,
    currency: items[0]?.currency ?? 'USD',
    items,
    includeItems: true,
  })
  return built.request !== null && canonicalJson(built.request) === canonicalJson(plan)
}

function deriveForm(plan: ProjectionRequest): PlanFormState {
  const people = plan.people ?? []
  const household = people.length > 0
  const itemized = Array.isArray(plan.expenses)
  const mortgage = plan.mortgage
  return {
    savingYears: household ? hiddenSavingYears : String(plan.savingYears ?? 0),
    drawdownYears: String(plan.drawdownYears ?? 0),
    annualWithdrawal: itemized ? '0.00' : centsToInput(plan.annualWithdrawalCents ?? 0),
    withdrawalInflationRate: basisPointsToInput(plan.annualWithdrawalInflationRateBasisPoints ?? 0),
    householdPlan: household,
    people: household ? people.map(personFormFromPlan) : defaultPeople.map((person) => ({ ...person })),
    gapWithdrawal: household ? centsToInput(plan.gapAnnualWithdrawalCents ?? 0) : defaultGapWithdrawal,
    itemizeExpenses: itemized,
    expenses: itemized ? (plan.expenses ?? []).map(expenseFormFromPlan) : presetExpenses(''),
    mortgageEnabled: mortgage != null,
    mortgage: mortgage ? mortgageFormFromPlan(mortgage) : { ...emptyMortgage },
  }
}

function personFormFromPlan(person: ProjectionPerson): PersonForm {
  return { id: person.id, name: person.name, savingYears: String(person.savingYears) }
}

function expenseFormFromPlan(expense: ProjectionExpense, index: number): ExpenseForm {
  const toYear = expense.toYear || expense.years || 0
  return {
    id: expense.id || `expense-${index + 1}`,
    name: expense.name,
    amount: centsToInput(expense.annualAmountCents),
    inflationRate: expense.inflationRateBasisPoints != null ? basisPointsToInput(expense.inflationRateBasisPoints) : '',
    fromYear: expense.fromYear ? String(expense.fromYear) : '',
    toYear: toYear ? String(toYear) : '',
  }
}

function mortgageFormFromPlan(mortgage: ProjectionMortgage): MortgageForm {
  return {
    balance: centsToInput(mortgage.balanceCents),
    rate: basisPointsToInput(mortgage.annualRateBasisPoints),
    payment: centsToInput(mortgage.monthlyPaymentCents),
  }
}

function financialItemFromPlanItem(
  raw: Record<string, unknown>,
  id: string,
  index: number,
  stamps: { createdAt: string; updatedAt: string } | undefined,
  exportedAt: string,
): FinancialItem {
  const createdAt = stamps?.createdAt || exportedAt
  const item: FinancialItem = {
    id,
    name: raw.name as string,
    amountCents: raw.amountCents as number,
    currency: raw.currency as string,
    annualReturnRateBasisPoints: raw.annualReturnRateBasisPoints as number,
    annualContributionCents: raw.annualContributionCents as number,
    inflateAnnualContribution: raw.inflateAnnualContribution === true,
    sortOrder: Number.isSafeInteger(raw.sortOrder) ? (raw.sortOrder as number) : index,
    createdAt,
    updatedAt: stamps?.updatedAt || exportedAt,
  }
  if (Number.isSafeInteger(raw.drawdownAnnualReturnRateBasisPoints)) {
    item.drawdownAnnualReturnRateBasisPoints = raw.drawdownAnnualReturnRateBasisPoints as number
  }
  if (typeof raw.ownerId === 'string' && raw.ownerId !== '') {
    item.ownerId = raw.ownerId
  }
  if (raw.withdrawalPriority === 1 || raw.withdrawalPriority === 3) {
    item.withdrawalPriority = raw.withdrawalPriority
  }
  if (Number.isSafeInteger(raw.withdrawalAvailableAfterYear)) {
    item.withdrawalAvailableAfterYear = raw.withdrawalAvailableAfterYear as number
  }
  return item
}

function planShapeError(plan: Record<string, unknown>) {
  const whole = (field: string) => {
    const value = plan[field]
    if (value === undefined) return null
    return Number.isSafeInteger(value) ? null : `The plan’s ${field} must be a whole number.`
  }
  for (const field of [
    'savingYears',
    'drawdownYears',
    'annualWithdrawalCents',
    'annualWithdrawalInflationRateBasisPoints',
    'gapAnnualWithdrawalCents',
  ]) {
    const error = whole(field)
    if (error) return error
  }
  if (plan.people !== undefined && !Array.isArray(plan.people)) {
    return 'The plan’s people must be a list.'
  }
  if (Array.isArray(plan.people)) {
    for (let index = 0; index < plan.people.length; index += 1) {
      const error = personShapeError(plan.people[index], index)
      if (error) return error
    }
  }
  if (plan.expenses !== undefined && !Array.isArray(plan.expenses)) {
    return 'The plan’s expenses must be a list.'
  }
  if (Array.isArray(plan.expenses)) {
    for (let index = 0; index < plan.expenses.length; index += 1) {
      const error = expenseShapeError(plan.expenses[index], index)
      if (error) return error
    }
  }
  if (plan.mortgage !== undefined) {
    const error = mortgageShapeError(plan.mortgage)
    if (error) return error
  }
  return null
}

function personShapeError(value: unknown, index: number) {
  const label = `Person ${index + 1}`
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${label} in the plan must be an object.`
  }
  const person = value as Record<string, unknown>
  const unexpected = Object.keys(person).find((key) => !['id', 'name', 'savingYears'].includes(key))
  if (unexpected) return `${label} has an unexpected field, "${unexpected}".`
  if (typeof person.id !== 'string' || person.id.trim() === '') return `${label} needs an id.`
  if (typeof person.name !== 'string') return `${label} needs a name.`
  if (!Number.isSafeInteger(person.savingYears)) return `${label}’s savingYears must be a whole number.`
  return null
}

function expenseShapeError(value: unknown, index: number) {
  const label = `Expense ${index + 1}`
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${label} in the plan must be an object.`
  }
  const expense = value as Record<string, unknown>
  const allowed = ['id', 'name', 'annualAmountCents', 'inflationRateBasisPoints', 'fromYear', 'toYear', 'years']
  const unexpected = Object.keys(expense).find((key) => !allowed.includes(key))
  if (unexpected) return `${label} has an unexpected field, "${unexpected}".`
  if (expense.id !== undefined && typeof expense.id !== 'string') return `${label}’s id must be text.`
  if (typeof expense.name !== 'string') return `${label} needs a name.`
  if (!Number.isSafeInteger(expense.annualAmountCents)) return `${label}’s annualAmountCents must be a whole number.`
  for (const field of ['inflationRateBasisPoints', 'fromYear', 'toYear', 'years']) {
    if (expense[field] !== undefined && !Number.isSafeInteger(expense[field])) {
      return `${label}’s ${field} must be a whole number.`
    }
  }
  return null
}

function mortgageShapeError(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'The plan’s mortgage must be an object.'
  }
  const mortgage = value as Record<string, unknown>
  const allowed = ['balanceCents', 'annualRateBasisPoints', 'monthlyPaymentCents']
  const unexpected = Object.keys(mortgage).find((key) => !allowed.includes(key))
  if (unexpected) return `The plan’s mortgage has an unexpected field, "${unexpected}".`
  for (const field of allowed) {
    if (!Number.isSafeInteger(mortgage[field])) return `The plan’s mortgage ${field} must be a whole number.`
  }
  return null
}

function unexpectedItemField(item: unknown) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  return Object.keys(item as Record<string, unknown>).find((key) => !itemFields.has(key)) ?? null
}

function readUiForm(value: unknown): PlanFormState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const ui = value as Record<string, unknown>
  if (
    typeof ui.savingYears !== 'string' ||
    typeof ui.drawdownYears !== 'string' ||
    typeof ui.annualWithdrawal !== 'string' ||
    typeof ui.withdrawalInflationRate !== 'string' ||
    typeof ui.householdPlan !== 'boolean' ||
    typeof ui.gapWithdrawal !== 'string' ||
    typeof ui.itemizeExpenses !== 'boolean' ||
    typeof ui.mortgageEnabled !== 'boolean'
  ) {
    return null
  }
  const people = readPersonForms(ui.people)
  const expenses = readExpenseForms(ui.expenses)
  const mortgage = readMortgageForm(ui.mortgage)
  if (!people || !expenses || !mortgage) return null
  return {
    savingYears: ui.savingYears,
    drawdownYears: ui.drawdownYears,
    annualWithdrawal: ui.annualWithdrawal,
    withdrawalInflationRate: ui.withdrawalInflationRate,
    householdPlan: ui.householdPlan,
    people,
    gapWithdrawal: ui.gapWithdrawal,
    itemizeExpenses: ui.itemizeExpenses,
    expenses,
    mortgageEnabled: ui.mortgageEnabled,
    mortgage,
  }
}

function readPersonForms(value: unknown): PersonForm[] | null {
  if (!Array.isArray(value)) return null
  const people: PersonForm[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null
    const person = entry as Record<string, unknown>
    if (typeof person.id !== 'string' || typeof person.name !== 'string' || typeof person.savingYears !== 'string') return null
    people.push({ id: person.id, name: person.name, savingYears: person.savingYears })
  }
  return people
}

function readExpenseForms(value: unknown): ExpenseForm[] | null {
  if (!Array.isArray(value)) return null
  const expenses: ExpenseForm[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null
    const expense = entry as Record<string, unknown>
    if (
      typeof expense.id !== 'string' ||
      typeof expense.name !== 'string' ||
      typeof expense.amount !== 'string' ||
      typeof expense.inflationRate !== 'string' ||
      typeof expense.fromYear !== 'string' ||
      typeof expense.toYear !== 'string'
    ) {
      return null
    }
    expenses.push({
      id: expense.id,
      name: expense.name,
      amount: expense.amount,
      inflationRate: expense.inflationRate,
      fromYear: expense.fromYear,
      toYear: expense.toYear,
    })
  }
  return expenses
}

function readMortgageForm(value: unknown): MortgageForm | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const form = value as Record<string, unknown>
  if (typeof form.balance !== 'string' || typeof form.rate !== 'string' || typeof form.payment !== 'string') return null
  return { balance: form.balance, rate: form.rate, payment: form.payment }
}

function readTimestamps(ui: unknown) {
  const stamps: Record<string, { createdAt: string; updatedAt: string }> = {}
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return stamps
  const raw = (ui as Record<string, unknown>).itemTimestamps
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return stamps
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const stamp = entry as Record<string, unknown>
    if (typeof stamp.createdAt === 'string' && stamp.createdAt !== '' && typeof stamp.updatedAt === 'string' && stamp.updatedAt !== '') {
      stamps[id] = { createdAt: stamp.createdAt, updatedAt: stamp.updatedAt }
    }
  }
  return stamps
}

function readCounter(ui: unknown) {
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return null
  const value = (ui as Record<string, unknown>).lastSessionItemNumber
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null
}

function summarizeProblems(problems: string[]) {
  const shown = problems.slice(0, 3).join(' ')
  return problems.length > 3 ? `${shown} (and ${pluralize(problems.length - 3, 'more problem', 'more problems')})` : shown
}

function canonicalJson(value: unknown) {
  return JSON.stringify(canonicalize(value))
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((key) => [key, canonicalize((value as Record<string, unknown>)[key])]),
    )
  }
  return value
}
