// Apply before image/document sniffing as well as UTF-8 fallback. Keep source scripts readable.
const programName =
  /\.(?:hex|ihex|ihx|srec|s19|s28|s37|mot|uf2|elf|axf|efi|exe|com|scr|pif|dll|sys|ocx|cpl|msi|msp|msix|appx|appimage|dylib|so(?:\.\d+)*|node|wasm|class|jar|apk|dex|o|pyc)$/i;
export function isProgramName(name: string) {
  return programName.test(name);
}

// Binary signatures are checked independently of the file name and declared MIME type.
export function hasProgramHeader(bytes: Uint8Array) {
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true; // DOS / PE
  if (bytes.length < 4) return false;
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  switch (magic) {
    case 0x7f454c46: // ELF
    case 0x0061736d: // WebAssembly
    case 0xcafebabe: // Java / universal Mach-O
    case 0xbebafeca:
    case 0xcafebabf:
    case 0xbfbafeca:
    case 0xfeedface:
    case 0xcefaedfe:
    case 0xfeedfacf:
    case 0xcffaedfe:
    case 0x5546320a: // UF2
      return true;
  }
  // Intel HEX is printable ASCII. Recognize a record even without the .hex suffix.
  if (bytes[0] !== 0x3a || bytes.length < 11) return false;
  const prefix = String.fromCharCode(...bytes.subarray(0, 11));
  return /^:[a-f\d]{6}0[0-5][a-f\d]{2}$/i.test(prefix);
}
