import { ToolIcon, fileIcon } from "@renderer/features/projectTools/components/ToolIcon";
export function AttachmentFileIcon({ name }: { name: string }) {
  return <ToolIcon className="attachment-file-icon" file name={fileIcon(name)} />;
}
