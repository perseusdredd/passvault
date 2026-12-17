import { CreditCard, FileText, Landmark, KeyRound, StickyNote, UserRound, Asterisk, Shapes } from 'lucide-react';
import type { ItemType } from '@core/models/item';

const ICONS: Partial<Record<ItemType, typeof KeyRound>> = {
  login: KeyRound, password: Asterisk, secureNote: StickyNote, creditCard: CreditCard,
  identity: UserRound, document: FileText, bankAccount: Landmark,
};

export function TypeIcon({ type, size = 16 }: { type: ItemType; size?: number }) {
  const Icon = ICONS[type] ?? Shapes;
  return <Icon size={size} aria-hidden="true" />;
}
