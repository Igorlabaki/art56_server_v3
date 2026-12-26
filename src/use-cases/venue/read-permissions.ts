// Shared business rules. Each list contains alternatives, not cumulative rights.
export const calendarReaders = ["VIEW_VENUE_CALENDAR", "VIEW_PROPOSAL_DATES", "VIEW_VENUE_EVENTS"] as const;
export const paymentEditors = ["EDIT_PROPOSAL_PAYMENTS"] as const;
export const paymentReaders = ["VIEW_PROPOSAL_PAYMENTS", ...paymentEditors] as const;
export const quoteReaders = ["VIEW_VENUE_PROPOSALS", "EDIT_VENUE_INFO"] as const;
export const reportReader = "VIEW_VENUE_ANALYSIS";
