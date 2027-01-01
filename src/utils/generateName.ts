import { apiFetch } from "./api";

/** A random display name from the server; throws when it can't give one (its error page must not become the name) */
export async function generateName(): Promise<string> {
  const response = await apiFetch("/generateName");
  if (!response.ok) {
    throw new Error(`/generateName responded ${response.status}`);
  }
  return response.text();
}
