export function messageInput(
  text: string,
  images: string[],
  textElements: { byteRange: { start: number; end: number }; placeholder: string }[] = [],
) {
  return [
    ...(text.trim() ? [{ type: "text", text, text_elements: textElements }] : []),
    ...images.map((url) => ({ type: "image", url })),
  ];
}
