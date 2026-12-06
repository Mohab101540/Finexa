import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { errorText, useAuth } from '@/auth';
import { Card, ReasonCard, Txt } from '@/components/finexa-ui';
import { type Progress, STATUS_TEXT } from '@/components/onboarding';
import { C, F } from '@/constants/theme';
import { get, money, Reason } from '@/demo-data';
import { readPhoneSms } from '@/phone-sms';

type Repayment = {
  status: 'nothing_owed' | 'paid' | 'waiting_for_approval' | 'late';
  owed: number;
  due_date: string;
  by?: string;
} | null;
type PayoutAccount = { masked: string; holder: string; kind: 'wallet' | 'bank' } | null;
type Limit = {
  available: number;
  max_withdrawal: number;
  tier: string;
  reasons: Reason[];
  attendance: { status: string };
  repayment: Repayment;
  payout_account: PayoutAccount;
};
type Me = { tier: string; on_time_streak: number; debit_mandate: string | null; backup_card: string | null; method: string };
type Quote = { contract_id: string; amount: number; fee: number; total: number; expires_in_minutes: number; demo_code: string };

const REPAY_TEXT = {
  nothing_owed: 'Nothing to repay.',
  paid: 'Repaid',
  waiting_for_approval: 'Repayment request sent to your wallet. Approve it to pay',
  late: 'Late: the 5 grace days have passed. You still owe',
};

const post = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function AccountCard() {
  const { account, logout, setOnboarding } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [messages, setMessages] = useState<object[] | null>(null); // the phone's SMS, read once per check
  const [limit, setLimit] = useState<Limit | null>(null);
  const [amount, setAmount] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [code, setCode] = useState('');
  const [payTo, setPayTo] = useState({ account: account?.phone ?? '', holder: account?.name ?? '' });
  const [card, setCard] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    get<Me>('/me').then(setMe).catch(() => setMe(null));
    get<Progress>('/onboarding').then(setProgress).catch(() => setProgress(null));
  }, []);

  const verify = () =>
    run(async () => {
      setProgress(await get<Progress>('/onboarding/verify', post({})));
    });

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const check = () =>
    run(async () => {
      const sms = Platform.OS === 'ios' ? [] : await readPhoneSms();
      setMessages(sms);
      setLimit(await get<Limit>('/limit', post({ messages: sms })));
      setDone(null);
    });

  const refresh = async (text: string) => {
    setDone(text);
    setLimit(await get<Limit>('/limit', post({ messages })));
    setMe(await get<Me>('/me'));
  };

  const askQuote = () =>
    run(async () => {
      const q = await get<Quote>('/withdraw/quote', post({ messages, amount: Number(amount) }));
      setQuote(q);
      setCode(q.demo_code); // shortcut: no SMS gateway yet, so the code is filled in; the real one comes by SMS
      setDone(null);
    });

  const sign = () =>
    run(async () => {
      const res = await get<{ withdrawn: number; fee: number; total_owed: number; sent_to: string }>(
        '/withdraw',
        post({ messages, amount: quote!.amount, contract_id: quote!.contract_id, code }),
        30000,
      );
      setQuote(null);
      setAmount('');
      await refresh(
        `Sent EGP ${money(res.withdrawn)} to ${res.sent_to}. You owe EGP ${money(res.total_owed)} (fee EGP ${money(res.fee, 0)}) on payday.`,
      );
    });

  const savePayTo = () => run(async () => refresh(`Payouts go to ${(await get<NonNullable<PayoutAccount>>('/payout-account', post(payTo))).masked}.`));
  const approve = () =>
    run(async () => {
      const r = await get<{ paid: number; still_owed: number }>('/repay/approve', post({}));
      await refresh(`Paid EGP ${money(r.paid)}. Still owed: EGP ${money(r.still_owed)}.`);
    });
  const mandate = () => run(async () => refresh(`Direct debit set up (${(await get<{ mandate: string }>('/repay/mandate', post({}))).mandate}).`));
  const saveCard = () =>
    run(async () => {
      await get('/repay/card', post({ last4: card }));
      setCard('');
      await refresh('Card saved. It is charged only if a repayment is still unpaid 5 days after payday.');
    });

  if (!account) return null;
  return (
    <Card style={{ gap: 10, borderColor: C.indigo + '66' }}>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Txt style={s.title}>{account.name}</Txt>
          <Txt style={s.hint}>
            {account.phone} · {me ? `${me.tier}, ${me.on_time_streak} on time in a row` : 'Starter'}
          </Txt>
        </View>
        <Pressable accessibilityRole="button" onPress={logout} style={s.logout}>
          <Txt style={s.logoutText}>Log out</Txt>
        </Pressable>
      </View>

      {progress && (
        <View style={[s.row, s.verify]}>
          <View style={{ flex: 1 }}>
            <Txt style={[s.verifyLabel, { color: STATUS_TEXT[progress.status].color }]}>{STATUS_TEXT[progress.status].label}</Txt>
            <Txt style={s.note}>
              {progress.status === 'incomplete'
                ? `${progress.missing.length} sign-up ${progress.missing.length === 1 ? 'step' : 'steps'} left`
                : progress.status === 'rejected'
                  ? `Reviewer: ${progress.review_note}`
                  : progress.face?.reason ?? 'ID, selfie, work and HR letter sent'}
            </Txt>
          </View>
          {progress.status === 'incomplete' || progress.status === 'rejected' ? (
            <Pressable accessibilityRole="button" onPress={() => setOnboarding(true)} style={s.logout}>
              <Txt style={s.logoutText}>Finish</Txt>
            </Pressable>
          ) : progress.status === 'needs_review' ? (
            <Pressable accessibilityRole="button" disabled={busy} onPress={verify} style={s.logout}>
              <Txt style={s.logoutText}>Approve (demo)</Txt>
            </Pressable>
          ) : null}
        </View>
      )}

      {limit ? (
        <>
          <Txt style={s.label}>Your real limit, from this phone's SMS</Txt>
          <Txt style={s.amount}>EGP {money(limit.available)}</Txt>
          <Txt style={s.hint}>Most you can withdraw now, after the fee: EGP {money(limit.max_withdrawal)}</Txt>
          {limit.reasons.slice(0, 4).map((r, i) => (
            <ReasonCard key={i} reason={r} />
          ))}
          {limit.repayment && limit.repayment.status !== 'nothing_owed' && (
            <View style={[s.verify, { gap: 6 }]}>
              <Txt style={[s.verifyLabel, limit.repayment.status === 'late' && { color: C.red }]}>
                {REPAY_TEXT[limit.repayment.status]}
                {limit.repayment.status === 'paid'
                  ? ` by ${limit.repayment.by}.`
                  : ` EGP ${money(limit.repayment.owed)} (due ${limit.repayment.due_date}).`}
              </Txt>
              {limit.repayment.status !== 'paid' && (
                <Pressable accessibilityRole="button" disabled={busy} onPress={approve} style={s.secondary}>
                  <Txt style={s.secondaryText}>Approve the repayment</Txt>
                </Pressable>
              )}
            </View>
          )}

          {limit.payout_account ? (
            <Txt style={s.note}>
              Money goes to {limit.payout_account.kind === 'bank' ? 'bank account' : 'wallet'} {limit.payout_account.masked} ·{' '}
              {limit.payout_account.holder}
            </Txt>
          ) : (
            <View style={[s.verify, { gap: 6 }]}>
              <Txt style={s.verifyLabel}>Where should the money go?</Txt>
              <Txt style={s.note}>A wallet number (01…) or a bank IBAN (EG…) in your own name. It can't be changed to someone else's.</Txt>
              <TextInput style={s.input} value={payTo.account} onChangeText={(t) => setPayTo({ ...payTo, account: t })} placeholder="01xxxxxxxxx or EG…" placeholderTextColor={C.faint} autoCapitalize="characters" />
              <TextInput style={s.input} value={payTo.holder} onChangeText={(t) => setPayTo({ ...payTo, holder: t })} placeholder="Name on the account" placeholderTextColor={C.faint} />
              <Pressable accessibilityRole="button" disabled={busy} onPress={savePayTo} style={s.secondary}>
                <Txt style={s.secondaryText}>Save payout account</Txt>
              </Pressable>
            </View>
          )}

          {limit.max_withdrawal > 0 && limit.payout_account && !quote && (
            <View style={s.row}>
              <TextInput
                style={s.input}
                value={amount}
                onChangeText={setAmount}
                keyboardType="numeric"
                placeholder="Amount in EGP"
                placeholderTextColor={C.faint}
              />
              <Pressable
                accessibilityRole="button"
                disabled={busy || !(Number(amount) > 0)}
                onPress={askQuote}
                style={[s.primary, !(Number(amount) > 0) && { backgroundColor: C.line }]}>
                <Txt style={s.primaryText}>Withdraw</Txt>
              </Pressable>
            </View>
          )}
          {quote && (
            <View style={[s.verify, { gap: 6 }]}>
              <Txt style={s.verifyLabel}>Sign the lender's contract</Txt>
              <Txt style={s.hint}>
                You get EGP {money(quote.amount)}. Fee EGP {money(quote.fee, 0)}. You repay EGP {money(quote.total)} on payday, 0%
                interest. Enter the 6-digit code to sign (valid {quote.expires_in_minutes} minutes).
              </Txt>
              <View style={s.row}>
                <TextInput style={s.input} value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} placeholder="Code" placeholderTextColor={C.faint} />
                <Pressable accessibilityRole="button" disabled={busy || code.length !== 6} onPress={sign} style={s.primary}>
                  <Txt style={s.primaryText}>Sign & send</Txt>
                </Pressable>
              </View>
              <Txt style={s.note}>Demo: the code is filled in because there is no SMS sender yet.</Txt>
              <Pressable accessibilityRole="button" onPress={() => setQuote(null)}>
                <Txt style={s.note}>Cancel</Txt>
              </Pressable>
            </View>
          )}
          {done && <Txt style={[s.hint, { color: C.green }]}>{done}</Txt>}

          {me && (
            <View style={[s.verify, { gap: 6 }]}>
              <Txt style={s.verifyLabel}>How you repay</Txt>
              <Txt style={s.note}>
                {me.debit_mandate
                  ? 'Bank direct debit on payday: nothing to do.'
                  : me.method === 'bank'
                    ? 'Set up a direct debit so payday repayment is automatic (needs a bank IBAN as payout account).'
                    : 'On payday we send a request to your wallet; you approve it, in full or in parts.'}
                {me.backup_card ? ` Backup card: ${me.backup_card}.` : ' Optional: a backup card, charged only 5 days after a missed payday.'}
              </Txt>
              {me.method === 'bank' && !me.debit_mandate && (
                <Pressable accessibilityRole="button" disabled={busy} onPress={mandate} style={s.secondary}>
                  <Txt style={s.secondaryText}>Set up direct debit</Txt>
                </Pressable>
              )}
              {!me.backup_card && (
                <View style={s.row}>
                  <TextInput style={s.input} value={card} onChangeText={setCard} keyboardType="number-pad" maxLength={4} placeholder="Card last 4 digits (demo)" placeholderTextColor={C.faint} />
                  <Pressable accessibilityRole="button" disabled={busy || card.length !== 4} onPress={saveCard} style={s.logout}>
                    <Txt style={s.logoutText}>Save card</Txt>
                  </Pressable>
                </View>
              )}
            </View>
          )}
        </>
      ) : (
        <Txt style={s.hint}>
          Reads this phone's SMS (with your permission) and works out how much you can withdraw. New accounts start at
          Starter with a personal cap of EGP 1,000.
        </Txt>
      )}

      <Pressable accessibilityRole="button" disabled={busy} onPress={check} style={s.secondary}>
        {busy ? <ActivityIndicator color={C.text} /> : <Txt style={s.secondaryText}>{limit ? 'Check again' : 'Check my limit'}</Txt>}
      </Pressable>
      {error && <Txt style={[s.hint, { color: C.red }]}>{error}</Txt>}
      <Txt style={s.note}>The demo below is the fictional demo user, not your account.</Txt>
    </Card>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { fontFamily: F.semibold, fontSize: 17 },
  label: { color: C.muted, fontFamily: F.medium, fontSize: 13, marginTop: 4 },
  amount: { fontFamily: F.bold, fontSize: 30, fontVariant: ['tabular-nums'] },
  hint: { color: C.muted, fontSize: 13, lineHeight: 19 },
  note: { color: C.faint, fontSize: 12 },
  verify: { borderTopColor: C.line, borderTopWidth: 1, paddingTop: 10 },
  verifyLabel: { fontFamily: F.semibold, fontSize: 14 },
  logout: { borderColor: C.line, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
  logoutText: { color: C.muted, fontFamily: F.semibold, fontSize: 13 },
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
  primary: { backgroundColor: C.indigo, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 18 },
  primaryText: { fontFamily: F.bold, fontSize: 14 },
  secondary: { borderColor: C.indigo + '88', borderWidth: 1, borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  secondaryText: { color: '#A5B4FC', fontFamily: F.semibold, fontSize: 14 },
});
