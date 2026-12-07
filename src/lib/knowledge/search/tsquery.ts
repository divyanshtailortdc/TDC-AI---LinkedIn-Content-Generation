/**
 * The keyword leg's query: an OR of the text's words for
 * to_tsquery('simple', …). websearch_to_tsquery ANDs every word, so a
 * natural question ("what does the enterprise plan cost") usually matches
 * nothing; an OR ranked by ts_rank_cd finds the chunks with the most of the
 * rare words. Common words are dropped, since 'simple' has no stopwords.
 */

const STOPWORDS = new Set(
  `a an and are as at be been but by can could did do does for from had has have how i if in into is it its
  me my of on or our should so than that the their them then there these they this to was we were what when
  where which who whom why will with would you your about after all also any because before being both each
  few more most other over same some such through under until up very just not no nor only own too out off
  again further once here those while during above below between get got make made use used using us
  der die das und oder les des une est pour que qui dans el la los las del por para con`.split(
    /\s+/
  )
)

/** Lexemes of the text: lower-cased words, numbers and simple tokens like "b2b" or "gpt-4". */
export function keywordTerms(text: string, max = 24): string[] {
  const words =
    text.toLowerCase().match(/[\p{L}\p{N}]+(?:[-'.][\p{L}\p{N}]+)*/gu) ?? []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of words) {
    // 'simple' splits on hyphens and apostrophes as well; keep whole tokens
    // for the parser to split again, but never characters tsquery treats
    // as operators.
    const word = raw.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    for (const part of word.split(' ')) {
      if (part.length < 2 && !/\d/.test(part)) continue
      if (STOPWORDS.has(part) || seen.has(part)) continue
      seen.add(part)
      out.push(part)
      if (out.length >= max) return out
    }
  }
  return out
}

/** "enterprise | pricing | seats", or null when nothing is left to search for. */
export function orTsquery(text: string, max = 24): string | null {
  const terms = keywordTerms(text, max)
  return terms.length > 0 ? terms.join(' | ') : null
}
