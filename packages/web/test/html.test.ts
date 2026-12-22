import { translator } from '@account-hub/i18n'
import { describe, expect, it } from 'vitest'
import { html, page, raw } from '../src/index.ts'

describe('html', () => {
  it('escapes inserted values', () => {
    expect(html`<p>${'<script>alert("x")</script>'}</p>`.value)
      .toBe('<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>')
    expect(html`<a href="${'" onclick="x'}">`.value).toBe('<a href="&quot; onclick=&quot;x">')
  })

  it('keeps nested templates and raw markup as they are', () => {
    const inner = html`<b>${'a & b'}</b>`
    expect(html`<p>${inner}${raw('<i>ok</i>')}</p>`.value).toBe('<p><b>a &amp; b</b><i>ok</i></p>')
  })

  it('renders lists and skips empty values', () => {
    expect(html`<ul>${['<1>', 2].map((x) => html`<li>${x}</li>`)}${null}${false}${undefined}</ul>`.value)
      .toBe('<ul><li>&lt;1&gt;</li><li>2</li></ul>')
  })
})

describe('page', () => {
  it('sets the language and has no inline scripts or styles', () => {
    const out = page({ locale: 'pl', t: translator('pl'), title: 'Tytuł <x>', body: html`<p>treść</p>` })
    expect(out).toContain('<html lang="pl">')
    expect(out).toContain('<title>Tytuł &lt;x&gt; · pepelke.com</title>')
    expect(out).not.toMatch(/<script|<style|style="/)
  })
})
