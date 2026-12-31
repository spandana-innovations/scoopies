import { getProduct, listProducts } from "../db/products";

/** Server side of partials/item-picker: shared by the New order and Swiggy forms. */
export interface PickedItem {
  id: number;
  qty: number;
}

/** In-stock products in the shape the picker needs. */
export function pickerProducts() {
  return listProducts()
    .filter((p) => p.stock > 0)
    .map((p) => ({ id: p.id, no: p.item_number, name: p.name, category: p.category, price: p.price_paise, stock: p.stock }));
}

/** Reads the posted rows, merging repeats so stock is checked per product. */
export function readItems(body: Record<string, unknown>): PickedItem[] {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(String);
  const qtys = list(body.qty);
  const wanted = new Map<number, number>();
  list(body.pid).forEach((pid, i) => {
    const id = Number(pid);
    const qty = Number(qtys[i]);
    if (Number.isInteger(id) && Number.isInteger(qty) && qty > 0) wanted.set(id, (wanted.get(id) ?? 0) + qty);
  });
  return [...wanted].map(([id, qty]) => ({ id, qty }));
}

/** Stock may have sold since the page was opened. Returns a message if anything is wrong. */
export function checkItems(items: PickedItem[]): string | null {
  if (items.length === 0) return "Add at least one item to the order.";
  const problems: string[] = [];
  for (const { id, qty } of items) {
    const p = getProduct(id);
    if (!p || p.is_active !== 1 || p.stock <= 0) problems.push(`${p?.name ?? "An item"} is no longer available`);
    else if (qty > p.stock) problems.push(`only ${p.stock} × ${p.name} left`);
  }
  return problems.length
    ? `Stock has changed: ${problems.join("; ")}. The items below are updated. Please check and create the order again.`
    : null;
}
