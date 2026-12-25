import { api, type SavedPrivateKeyRecord } from "@/lib/api";

export interface SavedPrivateKey {
  id: string;
  name: string;
  maskedPreview: string;
  encrypted: boolean;
  createdAt: string;
  updatedAt: string;
}

function fromRecord(record: SavedPrivateKeyRecord): SavedPrivateKey {
  return {
    id: record.id,
    name: record.name,
    maskedPreview: record.maskedPreview ?? "••••••",
    encrypted: Boolean(record.encrypted),
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export async function listSavedPrivateKeys(): Promise<SavedPrivateKey[]> {
  const data = await api.listSavedPrivateKeys();
  const list = data.privateKeys ?? data.keys ?? [];
  return list.map(fromRecord);
}

export async function savePrivateKey(
  name: string,
  content: string,
): Promise<SavedPrivateKey> {
  const data = await api.savePrivateKey({
    name,
    value: content,
  });
  const record = data.privateKey ?? data.key;
  if (!record) {
    throw new Error("Failed to save private key");
  }
  return fromRecord(record);
}

export async function deleteSavedPrivateKey(id: string): Promise<void> {
  await api.deleteSavedPrivateKey(id);
}

export async function maybeSavePrivateKey(
  name: string,
  content: string,
  shouldSave: boolean,
): Promise<void> {
  if (!shouldSave || !content.trim()) return;
  await savePrivateKey(name, content);
}
