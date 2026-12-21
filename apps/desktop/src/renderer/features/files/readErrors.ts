import { selectMessages } from "@codexbun/presentation/locale";
import { officeFileLimitMiB, projectFileErrors } from "@shared/workspace/projectFiles";

export const fileReadErrors = selectMessages<Record<keyof typeof projectFileErrors, string>>({
  "zh-CN": projectFileErrors,
  "en-US": {
    invalid: "Only regular files and folders within the project are supported.",
    changed: "Project contents changed. Reload the file or folder.",
    binary: "Only UTF-8 plain text can be previewed.",
    oversized: "This file exceeds 128 KiB and can't be edited.",
    textPreviewOversized: "Text files over 8 MiB cannot be previewed.",
    imageOversized: "This image exceeds 8 MiB and can't be previewed.",
    unsupported: "This binary file can't be previewed.",
    officeOversized: `This document exceeds ${officeFileLimitMiB} MiB and can't be previewed.`,
    officeContentLimit: "The document contents exceed the preview limit.",
    invalidPdf: "Couldn't read this PDF. The format is invalid or the file is damaged.",
    invalidOffice:
      "Couldn't read this Office document. The format is invalid or the file is damaged.",
    encryptedPdf: "This PDF is encrypted. Its contents can't be read.",
    encryptedOffice: "This Office document is encrypted. Its contents can't be read.",
    pdfTimedOut: "Reading the PDF timed out.",
    invalidDocumentRange: "The requested page, sheet, or cell range is outside the readable area.",
    invalidImage: "This image can't be previewed because its format doesn't match the extension.",
    privateKey: "Private key files aren't previewed.",
    busy: "The project is being read. Try again shortly.",
    staleWorkspace: "The project changed. Reopen Project tools.",
    unavailable:
      "Couldn't read the project contents. They may have moved, or you may not have access.",
  },
  "ja-JP": {
    invalid: "プロジェクト内の通常のファイルとフォルダーのみ対応しています。",
    changed:
      "プロジェクトの内容が変更されました。ファイルまたはフォルダーを再読み込みしてください。",
    binary: "UTF-8 のプレーンテキストのみプレビューできます。",
    oversized: "ファイルが 128 KiB を超えているため、編集できません。",
    textPreviewOversized: "テキストが 8 MiB を超えているため、プレビューできません。",
    imageOversized: "画像が 8 MiB を超えているため、プレビューできません。",
    unsupported: "このバイナリファイルはプレビューできません。",
    officeOversized: `文書が ${officeFileLimitMiB} MiB を超えているため、プレビューできません。`,
    officeContentLimit: "文書の内容がプレビューの上限を超えています。",
    invalidPdf: "PDF を読み込めませんでした。形式が無効か、ファイルが破損しています。",
    invalidOffice: "Office 文書を読み込めませんでした。形式が無効か、ファイルが破損しています。",
    encryptedPdf: "この PDF は暗号化されているため、内容を読み込めません。",
    encryptedOffice: "この Office 文書は暗号化されているため、内容を読み込めません。",
    pdfTimedOut: "PDF の読み込みがタイムアウトしました。",
    invalidDocumentRange: "指定したページ、シート、またはセル範囲は読み込み可能な範囲外です。",
    invalidImage: "画像の形式が拡張子と一致しないため、プレビューできません。",
    privateKey: "秘密鍵ファイルはプレビューできません。",
    busy: "プロジェクトを読み込み中です。しばらくしてからもう一度お試しください。",
    staleWorkspace: "プロジェクトが切り替わりました。プロジェクトツールを開き直してください。",
    unavailable:
      "プロジェクトの内容を読み込めませんでした。移動されたか、アクセス権がない可能性があります。",
  },
});

export function localizedFileReadError(error: unknown) {
  const detail = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const key = (Object.keys(projectFileErrors) as (keyof typeof projectFileErrors)[]).find((key) =>
    detail.includes(projectFileErrors[key]),
  );
  return key === undefined ? undefined : fileReadErrors[key];
}
