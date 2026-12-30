const whole = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

export const formatEur = (amount: number) => (Number.isInteger(amount) ? whole : cents).format(amount);
