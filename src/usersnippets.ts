export interface UserSnippet {
  id: string;
  prefix: string;
  body: string;
}

const KEY = "beltran.snippets";

export function loadUserSnippets(): UserSnippet[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function persist(list: UserSnippet[]): UserSnippet[] {
  localStorage.setItem(KEY, JSON.stringify(list));
  return list;
}

export function addUserSnippet(prefix: string, body: string): UserSnippet[] {
  return persist([
    ...loadUserSnippets(),
    { id: crypto.randomUUID(), prefix: prefix.trim(), body },
  ]);
}

export function updateUserSnippet(id: string, prefix: string, body: string): UserSnippet[] {
  return persist(
    loadUserSnippets().map((s) => (s.id === id ? { ...s, prefix: prefix.trim(), body } : s)),
  );
}

export function removeUserSnippet(id: string): UserSnippet[] {
  return persist(loadUserSnippets().filter((s) => s.id !== id));
}
