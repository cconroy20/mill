// Types of sldasm-make.mjs (test assemblies in the storage of SolidWorks 2015 and later).
export function makeSldasm(xml: string): Uint8Array;
export function treeXml(parts: [string, string, number[], string?][], sub?: { name: string; transform: number[]; parts: [string, string, number[], string?][] } | null): string;
