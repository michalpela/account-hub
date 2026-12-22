import type { en } from './messages/en.ts'

type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'

type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>
}[keyof T & string]

type StripPlural<K extends string> = K extends `${infer Base}_${PluralSuffix}` ? Base : K

/** Every key that `t()` accepts, for example `login.retry`. Plural keys are used without the suffix. */
export type MessageKey = StripPlural<Leaves<typeof en>>

/**
 * Shape every language must have: the same groups and keys as English. Plural forms differ between
 * languages, so the extra checks for them (and for {{placeholders}}) live in checkMessages().
 */
export type Messages = {
  [G in keyof typeof en]: { [K in keyof (typeof en)[G] as StripPlural<K & string>]: string } & Record<string, string>
}
