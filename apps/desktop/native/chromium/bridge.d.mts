export const nativeHost: string;
export const maxMessageBytes: number;
export function pipeName(): string;
export function listenDesktopStatus(address?: string): Promise<() => void>;
