import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, TextInput, View } from 'react-native';

import { errorText } from '@/auth';
import { Card, Txt } from '@/components/finexa-ui';
import { takePhoto } from '@/components/onboarding';
import { C, F } from '@/constants/theme';
import { get, money, shortDate } from '@/demo-data';
import { stopTracking } from '@/work-tracking';

type Consents = Record<'sms' | 'location', { label: string; given: boolean; at: string | null }>;
type CashItem = { id: number; date: string; amount: number; category: string; note: string | null };
type Receipt = { amount: number | null; date: string | null; shop: string | null; found: string[] };

const CATEGORIES = ['groceries', 'eating_out', 'transport', 'bills', 'shopping', 'other'] as const;
const LABEL: Record<string, string> = {
  groceries: 'Groceries',
  eating_out: 'Eating out',
  transport: 'Transport',
  bills: 'Bills',
  shopping: 'Shopping',
  other: 'Other',
};
const WHY = {
  sms: 'Needed to check your limit. Only money SMS are used; OTPs and chats are skipped.',
  location: 'Needed for the work-hours check. Saying no deletes your location history.',
};

const post = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function PrivacyCard() {
  const [consents, setConsents] = useState<Consents | null>(null);
  const [cash, setCash] = useState<CashItem[]>([]);
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('groceries');
  const [receipt, setReceipt] = useState<{ date: string | null; shop: string | null } | null>(null); // FR-14 suggestion
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<Consents>('/consents').then(setConsents).catch(() => {});
    get<CashItem[]>('/cash').then(setCash).catch(() => {});
  }, []);

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const toggle = (purpose: keyof Consents, given: boolean) =>
    run(async () => {
      if (purpose === 'location' && !given) await stopTracking().catch(() => {});
      setConsents(await get<Consents>('/consents', post({ purpose, given })));
    });

  const addCash = () =>
    run(async () => {
      const date = receipt?.date ? `${receipt.date}T12:00:00` : null;
      setCash(await get<CashItem[]>('/cash', post({ amount: Number(amount), category, date, note: receipt?.shop ?? null })));
      setAmount('');
      setReceipt(null);
    });

  const readReceipt = () =>
    run(async () => {
      try {
        const photo = await takePhoto(false, false, () => setReading(true));
        if (!photo) return;
        const r = await get<Receipt>('/cash/receipt', post({ image: photo.base64 }), 60000);
        if (r.amount) setAmount(String(r.amount));
        setReceipt({ date: r.date, shop: r.shop });
        if (!r.found.length) throw new Error('Nothing could be read from that photo. Type the amount instead.');
      } finally {
        setReading(false);
      }
    });

  const remove = (id: number) => run(async () => setCash(await get<CashItem[]>(`/cash/${id}`, { method: 'DELETE' })));

  return (
    <Card style={{ gap: 10 }}>
      <Txt style={s.title}>Your consents</Txt>
      {consents &&
        (Object.keys(consents) as (keyof Consents)[]).map((p) => (
          <View key={p} style={s.row}>
            <View style={{ flex: 1 }}>
              <Txt style={s.label}>{consents[p].label}</Txt>
              <Txt style={s.muted}>{WHY[p]}</Txt>
            </View>
            <Switch
              accessibilityLabel={consents[p].label}
              value={consents[p].given}
              onValueChange={(v) => toggle(p, v)}
              trackColor={{ true: C.indigo, false: C.line }}
            />
          </View>
        ))}

      <Txt style={[s.title, { marginTop: 6 }]}>Cash spending</Txt>
      <Txt style={s.muted}>Cash doesn't show in SMS. Add it here and your financial health score counts it.</Txt>
      <View style={s.chips}>
        {CATEGORIES.map((c) => (
          <Pressable
            key={c}
            accessibilityRole="button"
            accessibilityState={{ selected: c === category }}
            onPress={() => setCategory(c)}
            style={[s.chip, c === category && { borderColor: C.indigo, backgroundColor: C.indigo + '33' }]}>
            <Txt style={s.chipText}>{LABEL[c]}</Txt>
          </Pressable>
        ))}
      </View>
      <View style={s.row}>
        <TextInput
          style={s.input}
          value={amount}
          onChangeText={setAmount}
          keyboardType="numeric"
          placeholder="Amount in EGP"
          placeholderTextColor={C.faint}
        />
        <Pressable accessibilityRole="button" disabled={!(Number(amount) > 0)} onPress={addCash} style={s.button}>
          <Txt style={s.buttonText}>Add</Txt>
        </Pressable>
      </View>
      {receipt && (
        <Txt style={s.muted}>
          From the receipt{receipt.shop ? `: ${receipt.shop}` : ''}
          {receipt.date ? `, ${shortDate(receipt.date)}` : ', date not read (today is used)'}. Check the amount, then press Add.
        </Txt>
      )}
      <Pressable accessibilityRole="button" disabled={reading} onPress={readReceipt} style={s.button}>
        {reading ? <ActivityIndicator color={C.text} /> : <Txt style={[s.buttonText, { textAlign: 'center' }]}>Read a receipt photo</Txt>}
      </Pressable>
      {cash.slice(0, 5).map((c) => (
        <View key={c.id} style={s.row}>
          <Txt style={[s.muted, { flex: 1 }]}>
            {shortDate(c.date)} · {LABEL[c.category]}{c.note ? ` · ${c.note}` : ''} · EGP {money(c.amount, 0)}
          </Txt>
          <Pressable accessibilityRole="button" accessibilityLabel="Delete this cash entry" onPress={() => remove(c.id)}>
            <Txt style={[s.muted, { color: C.red }]}>Delete</Txt>
          </Pressable>
        </View>
      ))}
      {error && <Txt style={[s.muted, { color: C.red }]}>{error}</Txt>}
    </Card>
  );
}

const s = StyleSheet.create({
  title: { fontFamily: F.semibold, fontSize: 16 },
  label: { fontFamily: F.medium, fontSize: 14 },
  muted: { color: C.muted, fontSize: 13, lineHeight: 19, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderColor: C.line, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  chipText: { fontSize: 13 },
  input: {
    flex: 1,
    backgroundColor: C.bg,
    borderColor: C.line,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: C.text,
    fontFamily: F.regular,
    fontSize: 15,
  },
  button: { borderColor: C.line, borderWidth: 1, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 18 },
  buttonText: { fontFamily: F.semibold, fontSize: 14 },
});
