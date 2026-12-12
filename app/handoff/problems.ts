// What can go wrong with an order, in words a store owner understands.
export type Problem =
  | "unknown_sku"
  | "missing_sku"
  | "missing_address"
  | "duplicate_number"
  | "bad_key"
  | "no_answer"
  | "refused";

const FIELDS: Record<string, string> = {
  name: "customer's name",
  city: "city",
  zip: "ZIP code",
};

export function describeProblem(problem: string | null, detail: string | null) {
  switch (problem as Problem | null) {
    case null:
      return "";
    case "unknown_sku":
      return `The warehouse doesn't recognize ${detail}`;
    case "missing_sku":
      return `${detail} has no SKU`;
    case "missing_address":
      return `The ${FIELDS[detail ?? ""] ?? "shipping address"} is missing`;
    case "duplicate_number":
      return "The warehouse already has an order with this number";
    case "bad_key":
      return "The warehouse didn't accept the API key";
    case "no_answer":
      return "The warehouse didn't answer";
    default:
      return "The warehouse refused this order";
  }
}
