export interface Account { id: string; email: string; name: string; role: string; demo: boolean; label: string; offline: boolean }
export function who(): Promise<Account | null>;
export function goToSignIn(next?: string): void;
export function signOut(): Promise<void>;
