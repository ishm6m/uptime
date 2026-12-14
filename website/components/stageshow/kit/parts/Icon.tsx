import type { CSSProperties } from 'react'
import './Icon.css'
import { Archive02Icon, ArrowDown01Icon, ArrowRight01Icon, ArrowRight02Icon, ArrowUpRight01Icon, Calendar03Icon, Cancel01Icon, ChipIcon, Clock01Icon, CreditCardIcon, Delete02Icon, DragDropVerticalIcon, FaceIdIcon, FavouriteIcon, File02Icon, FlashIcon, Globe02Icon, Home01Icon, Mail01Icon, MoreHorizontalIcon, NfcIcon, Notification03Icon, PauseIcon, PlayIcon, PlusSignIcon, Search01Icon, SentIcon, Settings01Icon, SquareLock02Icon, StarIcon, Tick02Icon, UserIcon, Wifi01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'

const ICONS = {
  check: Tick02Icon, plus: PlusSignIcon, close: Cancel01Icon, 'chevron-right': ArrowRight01Icon, 'chevron-down': ArrowDown01Icon,
  search: Search01Icon, globe: Globe02Icon, external: ArrowUpRight01Icon, clock: Clock01Icon, archive: Archive02Icon, trash: Delete02Icon,
  more: MoreHorizontalIcon, arrow: ArrowRight02Icon, file: File02Icon, user: UserIcon, bell: Notification03Icon, card: CreditCardIcon,
  bolt: FlashIcon, lock: SquareLock02Icon, play: PlayIcon, pause: PauseIcon, faceid: FaceIdIcon, wifi: Wifi01Icon, heart: FavouriteIcon,
  star: StarIcon, calendar: Calendar03Icon, mail: Mail01Icon, send: SentIcon, home: Home01Icon, gear: Settings01Icon,
  grip: DragDropVerticalIcon, chip: ChipIcon, contactless: NfcIcon,
} as const
export type IconName = keyof typeof ICONS

/** A small Hugeicons icon in currentColor, at an absolute stroke so every glyph in a row shares one weight. */
export function Icon({ name, size = 16, stroke = 1.5, className, style }: { name: IconName; size?: number; stroke?: number; className?: string; style?: CSSProperties }) {
  return <HugeiconsIcon icon={ICONS[name]} size={size} strokeWidth={stroke} absoluteStrokeWidth className={`ss-icon${className ? ` ${className}` : ''}`} style={style} aria-hidden />
}
