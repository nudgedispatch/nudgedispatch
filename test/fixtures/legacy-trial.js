// Companies that were already on the 15-ride free trial before self-serve signup became paid (Jan 1, 2027).
// New signups now start paid (trial_billing = 'paid'), so tests that cover an existing trial sign up and then put
// the row back to exactly what a Nov 17 - Dec 31, 2026 signup stored: an auto-converting trial with a card on file,
// a trialing Stripe subscription, and no paid dates yet.
export function legacyTrialSql(where) {
  return `UPDATE companies SET trial_status = 'trial', trial_billing = 'auto', trial_ride_limit = 15, trial_days = 0,
    trial_converted_at = NULL, billing_status = 'active', billing_last_paid_at = NULL, billing_paid_through = NULL WHERE ${where}`;
}
