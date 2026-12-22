import { describe, expect, it } from 'vitest'
import { checkMessages, parseLanguageList, pickLocale, resources, translator } from '../src/index.ts'

describe('pickLocale', () => {
  it('takes the first supported language from an Accept-Language header', () => {
    expect(pickLocale('de-DE,de;q=0.9,pl;q=0.8,en;q=0.7')).toBe('pl')
    expect(pickLocale('en-GB,en;q=0.9,pl;q=0.8')).toBe('en')
  })

  it('respects q values, not only the order', () => {
    expect(pickLocale('en;q=0.5, pl;q=0.9')).toBe('pl')
    expect(pickLocale('pl;q=0, en')).toBe('en')
  })

  it('uses the sources in order and falls back to English', () => {
    expect(pickLocale(undefined, '', 'fr', 'pl-PL')).toBe('pl')
    expect(pickLocale('fr-FR', null, 'de')).toBe('en')
    expect(pickLocale()).toBe('en')
  })

  it('reads ui_locales, which is separated by spaces', () => {
    expect(parseLanguageList('fr-CA pl en')).toEqual(['fr-CA', 'pl', 'en'])
    expect(pickLocale('fr-CA pl en')).toBe('pl')
  })

  it('ignores junk', () => {
    expect(pickLocale('*;q=1, ;;, <script>')).toBe('en')
  })
})

describe('translator', () => {
  it('returns texts in the chosen language', () => {
    expect(translator('pl')('login.retry')).toBe('Spróbuj ponownie')
    expect(translator('en')('login.retry')).toBe('Try again')
  })

  it('inserts values without changing them (templates escape them)', () => {
    expect(translator('en')('error.code', { code: '<b>x</b>' })).toBe('Error code: <b>x</b>')
  })
})

describe('messages', () => {
  it('have the same keys, placeholders and the right plural forms in every language', () => {
    expect(checkMessages(resources, 'en')).toEqual([])
  })

  it('checkMessages finds missing keys, wrong placeholders and missing Polish plural forms', () => {
    const problems = checkMessages({
      en: { a: 'A {{name}}', items_one: '{{count}} item', items_other: '{{count}} items' },
      pl: { a: 'A {{imie}}', items_one: '{{count}} rzecz', items_other: '{{count}} rzeczy', extra: 'x' },
    }, 'en')
    expect(problems).toEqual(expect.arrayContaining([
      'pl: a must use the placeholders {{name}}',
      'pl: items needs the "few" form',
      'pl: items needs the "many" form',
      'pl: extra extra',
    ]))
  })
})
