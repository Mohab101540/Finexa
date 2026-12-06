import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { errorText } from '@/auth';
import { Card, Txt } from '@/components/finexa-ui';
import { type Progress } from '@/components/onboarding';
import { C, F } from '@/constants/theme';
import { API_URL, get, money, shortDate } from '@/demo-data';

type Person = Progress & { user_id: number; name: string; phone: string };
type Payment = { tx_id: string; status: string; answer: string | null; amount: number; sender: string; date: string; flag_reason: string | null };
type Queue = { identity: Person[]; payments: Payment[] };

export function ReviewerCard() {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('finexa-demo-reviewer'); // the backend's demo key (FINEXA_REVIEWER_KEY)
  const [queue, setQueue] = useState<Queue | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [bureau, setBureau] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = <T,>(path: string, body?: object) =>
    get<T>(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Reviewer-Key': key, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      setQueue(await call<Queue>('/review/queue'));
    } catch (e) {
      setError(errorText(e));
    }
  }

  const decide = (p: Person, approve: boolean) =>
    run(async () => {
      await call('/review/identity', { user_id: p.user_id, approve, note: notes[p.user_id] || null });
    });

  const loadBureau = () =>
    run(async () => {
      const res = await fetch(`${API_URL}/review/bureau`, { headers: { 'X-Reviewer-Key': key } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setBureau(await res.text());
    });

  if (!open)
    return (
      <Pressable accessibilityRole="button" onPress={() => { setOpen(true); run(async () => {}); }} style={s.button}>
        <Txt style={s.muted}>Reviewer screen (Finexa staff, demo) ›</Txt>
      </Pressable>
    );
  return (
    <Card style={{ gap: 10 }}>
      <Txt style={s.title}>Reviewer screen</Txt>
      <TextInput style={s.input} value={key} onChangeText={setKey} placeholder="Reviewer key" placeholderTextColor={C.faint} autoCapitalize="none" />

      <Txt style={s.label}>Sign-ups waiting ({queue?.identity.length ?? 0})</Txt>
      {queue?.identity.map((p) => (
        <View key={p.user_id} style={s.item}>
          <Txt style={s.label}>{p.name} · {p.phone}</Txt>
          <Txt style={s.muted}>
            ID •••• {p.national_id?.last4 ?? '?'} · face: {p.face?.reason ?? 'not checked'}
            {p.notes.length ? ` · ${p.notes.join(' · ')}` : ''}
          </Txt>
          <TextInput
            style={s.input}
            value={notes[p.user_id] ?? ''}
            onChangeText={(t) => setNotes({ ...notes, [p.user_id]: t })}
            placeholder="Reason, if you send it back"
            placeholderTextColor={C.faint}
          />
          <View style={s.row}>
            <Pressable accessibilityRole="button" onPress={() => decide(p, true)} style={[s.button, { borderColor: C.green }]}>
              <Txt style={[s.buttonText, { color: C.green }]}>Approve</Txt>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={!notes[p.user_id]} onPress={() => decide(p, false)} style={[s.button, { borderColor: C.red }]}>
              <Txt style={[s.buttonText, { color: notes[p.user_id] ? C.red : C.faint }]}>Send back</Txt>
            </Pressable>
          </View>
        </View>
      ))}

      <Txt style={s.label}>Payments explained by users ({queue?.payments.length ?? 0})</Txt>
      {queue?.payments.map((p) => (
        <View key={p.tx_id} style={s.item}>
          <Txt style={s.muted}>
            {shortDate(p.date)} · {p.sender} · EGP {money(p.amount, 0)} · {p.status === 'flagged' ? p.flag_reason : `user says: ${p.answer}`}
          </Txt>
          {p.status !== 'flagged' && (
            <Pressable accessibilityRole="button" onPress={() => run(async () => { await call('/review/payment', { tx_id: p.tx_id }); })} style={s.button}>
              <Txt style={s.buttonText}>Verify</Txt>
            </Pressable>
          )}
        </View>
      ))}

      <Pressable accessibilityRole="button" onPress={loadBureau} style={s.button}>
        <Txt style={s.buttonText}>Credit bureau file (CSV)</Txt>
      </Pressable>
      {bureau && (
        <Txt style={s.code} selectable>
          {bureau}
        </Txt>
      )}
      {error && <Txt style={[s.muted, { color: C.red }]}>{error}</Txt>}
      <Pressable accessibilityRole="button" onPress={() => setOpen(false)}>
        <Txt style={s.muted}>Close</Txt>
      </Pressable>
    </Card>
  );
}

const s = StyleSheet.create({
  title: { fontFamily: F.semibold, fontSize: 16 },
  label: { fontFamily: F.medium, fontSize: 14 },
  muted: { color: C.muted, fontSize: 13, lineHeight: 19, flexShrink: 1 },
  row: { flexDirection: 'row', gap: 8 },
  item: { gap: 6, borderTopColor: C.line, borderTopWidth: 1, paddingTop: 8 },
  code: { fontFamily: F.medium, fontSize: 11, borderColor: C.line, borderWidth: 1, borderRadius: 8, padding: 8 },
  input: {
    backgroundColor: C.bg,
    borderColor: C.line,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: C.text,
    fontFamily: F.regular,
    fontSize: 14,
  },
  button: { borderColor: C.line, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center' },
  buttonText: { fontFamily: F.semibold, fontSize: 14 },
});
