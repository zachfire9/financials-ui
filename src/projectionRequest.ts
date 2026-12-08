// Builds the POST /projections body from the form. Export uses this same
// function, so a saved plan is the request the app would send.

import type { ExpenseErrors, ExpenseForm } from './expenses'
import { validateExpenses } from './expenses'
import type { FinancialItem, FinancialItemPayload, ProjectionExpense, ProjectionMortgage, ProjectionPerson, ProjectionRequest } from './financialItemsApi'
import type { PersonForm } from './household'
import type { MortgageErrors, MortgageForm } from './mortgage'
import { validateMortgage } from './mortgage'
import { parseHundredths, parseWholeNumber } from './numberInput'
import { maximumInflationPercent, maximumProjectionYears, projectionMessages, type ProjectionField } from './projectionErrors'

export type ProjectionFormValues = {
  savingYears: string
  drawdownYears: string
  annualWithdrawal: string
  withdrawalInflationRate: string
  gapWithdrawal: string
}

type ProjectionInputs = {
  savingYears?: number
  drawdownYears: number
  annualWithdrawalCents: number
  annualWithdrawalInflationRateBasisPoints: number
  people?: ProjectionPerson[]
  gapAnnualWithdrawalCents?: number
}

type FieldErrors = Partial<Record<ProjectionField, string>>

export type ProjectionBuildInput = {
  values: ProjectionFormValues
  // Null is the single-person plan. An array is the household plan, and each
  // person's years replace the single saving-years field.
  people: PersonForm[] | null
  itemizeExpenses: boolean
  expenses: ExpenseForm[]
  mortgageEnabled: boolean
  mortgage: MortgageForm
  currency: string
  items: FinancialItem[]
  // Persistent mode omits items; the API loads the saved accounts. Ephemeral
  // mode, and every exported plan, sends them.
  includeItems: boolean
}

export type ProjectionBuildResult = {
  request: ProjectionRequest | null
  errors: FieldErrors
  expenseErrors: ExpenseErrors
  mortgageErrors: MortgageErrors
}

export function buildProjectionRequest(input: ProjectionBuildInput): ProjectionBuildResult {
  const { request: projectionInputs, errors } = validateProjectionForm(input.values, input.people, {
    itemized: input.itemizeExpenses,
  })
  const expenseResult = input.itemizeExpenses ? validateExpenses(input.expenses) : { expenses: null, errors: {} }
  const mortgageResult = input.mortgageEnabled ? validateMortgage(input.mortgage, input.currency) : { mortgage: null, errors: {} }
  if (!projectionInputs || (input.itemizeExpenses && !expenseResult.expenses) || (input.mortgageEnabled && !mortgageResult.mortgage)) {
    return { request: null, errors, expenseErrors: expenseResult.errors, mortgageErrors: mortgageResult.errors }
  }

  const request: ProjectionRequest = {
    ...projectionInputs,
    ...(input.itemizeExpenses && expenseResult.expenses ? { expenses: expenseResult.expenses, annualWithdrawalCents: 0 } : {}),
    ...(input.mortgageEnabled && mortgageResult.mortgage ? { mortgage: mortgageResult.mortgage } : {}),
    ...(input.includeItems ? { items: input.items.map((item) => ({ id: item.id, ...itemToPayload(item) })) } : {}),
  }
  return { request, errors, expenseErrors: expenseResult.errors, mortgageErrors: mortgageResult.errors }
}

// Validates the settings. With household people, each person's years replace
// the single saving years, and the gap withdrawal applies between retirements.
function validateProjectionForm(
  values: ProjectionFormValues,
  people: PersonForm[] | null,
  { itemized = false }: { itemized?: boolean } = {},
): { request: ProjectionInputs | null; errors: FieldErrors } {
  const errors: FieldErrors = {}
  const personYears = (people ?? []).map((person) => parseWholeNumber(person.savingYears, 0, maximumProjectionYears))
  ;(people ?? []).forEach((person, index) => {
    if (person.name.trim() === '') errors[`personName${index}` as ProjectionField] = projectionMessages.personName
    if (personYears[index] === null) errors[`personYears${index}` as ProjectionField] = projectionMessages.years
  })
  const gapAnnualWithdrawalCents = people ? parseHundredths(values.gapWithdrawal) : 0
  if (gapAnnualWithdrawalCents === null) errors.gapWithdrawal = projectionMessages.dollarAmount
  const savingYears = people
    ? personYears.every((years) => years !== null)
      ? Math.max(...(personYears as number[]))
      : null
    : parseWholeNumber(values.savingYears, 0, maximumProjectionYears)
  const drawdownYears = values.drawdownYears.trim() === '' ? 0 : parseWholeNumber(values.drawdownYears, 0, maximumProjectionYears)
  // Itemized expenses replace the single amount; they're validated separately.
  const annualWithdrawalCents = itemized ? 0 : parseHundredths(values.annualWithdrawal)
  const annualWithdrawalInflationRateBasisPoints = parseHundredths(values.withdrawalInflationRate)

  if (savingYears === null && !people) errors.savingYears = projectionMessages.years
  if (drawdownYears === null) errors.drawdownYears = projectionMessages.years
  if (annualWithdrawalCents === null) errors.annualWithdrawal = projectionMessages.dollarAmount
  if (annualWithdrawalInflationRateBasisPoints === null) errors.withdrawalInflationRate = projectionMessages.inflation

  // The same rules the projection API enforces, so they show up next to the
  // field instead of as an API error.
  if (savingYears !== null && drawdownYears !== null && savingYears + drawdownYears === 0) {
    errors.drawdownYears = projectionMessages.noYears
  }
  if (!itemized && drawdownYears !== null && drawdownYears > 0 && annualWithdrawalCents === 0) {
    errors.annualWithdrawal = projectionMessages.withdrawalRequired
  }
  if (annualWithdrawalInflationRateBasisPoints !== null && annualWithdrawalInflationRateBasisPoints > maximumInflationPercent * 100) {
    errors.withdrawalInflationRate = projectionMessages.inflationRange
  }

  if (
    savingYears === null ||
    drawdownYears === null ||
    annualWithdrawalCents === null ||
    annualWithdrawalInflationRateBasisPoints === null ||
    gapAnnualWithdrawalCents === null ||
    Object.keys(errors).length > 0
  ) {
    return { request: null, errors }
  }

  if (people) {
    return {
      request: {
        drawdownYears,
        annualWithdrawalCents,
        annualWithdrawalInflationRateBasisPoints,
        people: people.map((person, index) => ({
          id: person.id,
          name: person.name.trim(),
          savingYears: personYears[index] as number,
        })),
        gapAnnualWithdrawalCents,
      },
      errors,
    }
  }
  return {
    request: { savingYears, drawdownYears, annualWithdrawalCents, annualWithdrawalInflationRateBasisPoints },
    errors,
  }
}

export function itemToPayload(item: FinancialItem): FinancialItemPayload {
  const payload: FinancialItemPayload = {
    name: item.name,
    amountCents: item.amountCents,
    currency: item.currency,
    annualReturnRateBasisPoints: item.annualReturnRateBasisPoints,
    annualContributionCents: item.annualContributionCents,
    inflateAnnualContribution: item.inflateAnnualContribution,
    sortOrder: item.sortOrder,
  }

  if (item.drawdownAnnualReturnRateBasisPoints !== undefined) {
    payload.drawdownAnnualReturnRateBasisPoints = item.drawdownAnnualReturnRateBasisPoints
  }
  if (item.ownerId) {
    payload.ownerId = item.ownerId
  }
  if (item.withdrawalPriority === 1 || item.withdrawalPriority === 3) {
    payload.withdrawalPriority = item.withdrawalPriority
  }
  if (item.withdrawalAvailableAfterYear !== undefined) {
    payload.withdrawalAvailableAfterYear = item.withdrawalAvailableAfterYear
  }

  return payload
}
