import { identify, identifySounds, isConfident, soundsConfident } from '../src/lib/match'
import { phoneticKey } from '../src/lib/script'
import { SONGS } from '../src/lib/library'

const cases: [string, string][] = [
  ['ओम जय जगदीश हरे स्वामी जय जगदीश हरे', 'om-jai-jagdish-hare'],
  ['jai jagdish hare swami jai jagdish hare', 'om-jai-jagdish-hare'],
  ['जय हनुमान ज्ञान गुण सागर जय कपीश तिहुं लोक उजागर', 'hanuman-chalisa'],
  ['राम दूत अतुलित बल धामा', 'hanuman-chalisa'],
  ['जय गणेश जय गणेश जय गणेश देवा माता जाकी पार्वती', 'jai-ganesh-deva'],
  ['ओम जय शिव ओमकारा स्वामी जय शिव ओमकारा', 'om-jai-shiv-omkara'],
  ['ओम जय लक्ष्मी माता मैया जय लक्ष्मी माता', 'om-jai-lakshmi-mata'],
  ['आरती कुंज बिहारी की श्री गिरधर कृष्ण मुरारी की', 'aarti-kunj-bihari-ki'],
  ['जय अंबे गौरी मैया जय श्यामा गौरी', 'jai-ambe-gauri'],
  ['श्री रामचंद्र कृपालु भज मन हरण भव भय दारुणम्', 'shri-ramchandra-kripalu'],
  ['आरती कीजे हनुमान लला की दुष्ट दलन रघुनाथ कला की', 'aarti-kije-hanuman-lala-ki'],
  ['रघुपति राघव राजा राम पतित पावन सीता राम', 'raghupati-raghav-raja-ram'],
  ['જય અંબે ગૌરી મૈયા જય શ્યામા ગૌરી', 'jai-ambe-gauri'],
  ['तुम करुणा के सागर तुम पालनकर्ता', 'om-jai-jagdish-hare'],
  ['भूत पिशाच निकट नहीं आवे महावीर जब नाम सुनावे', 'hanuman-chalisa'],
]
let fail = 0
for (const [text, want] of cases) {
  const r = identify(text.split(/\s+/).map(phoneticKey))
  const s = identifySounds(text.split(/\s+/).map(phoneticKey))
  const ok = r[0].song.id === want && s[0].song.id === want
  if (!ok) fail++
  if (!soundsConfident(s)) console.log(`  (sounds not sure: ${s[0].score.toFixed(1)} vs ${s[1].score.toFixed(1)}, ${s[0].sure.toFixed(2)})`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} conf=${isConfident(r) ? 'y' : 'n'} ${r[0].song.id} ${r[0].score.toFixed(1)} vs ${r[1].score.toFixed(1)} @${r[0].position} "${r[0].song.words[r[0].position].text.en}" | ${text}`)
}
console.log('words per song:', SONGS.map((s) => s.words.length).join(','))
console.log(fail ? `${fail} failed` : 'all passed')
process.exit(fail ? 1 : 0)
