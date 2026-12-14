import type { AlertRow } from "../db.ts";

// ---------- قیمت ----------

export interface PriceCheck {
  hit: Data | null;
}
interface Data {
  price: number;
}

export function evalPriceAlert(alert: AlertRow, price: number): Data | null {
  const { target, target2, direction } = alert;
  switch (direction) {
    case "above":
      return target != null && price >= target ? { price } : null;
    case "below":
      return target != null && price <= target ? { price } : null;
    case "inside":
      return target != null && target2 != null && price >= Math.min(target, target2) && price <= Math.max(target, target2)
        ? { price }
        : null;
    case "outside":
      return target != null && target2 != null && (price < Math.min(target, target2) || price > Math.max(target, target2))
        ? { price }
        : null;
    default:
      return null;
  }
}
