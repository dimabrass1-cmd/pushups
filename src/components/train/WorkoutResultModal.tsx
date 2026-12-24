import type { Dispatch, SetStateAction } from 'react';
import { Mascot } from '../../game/mascot';
import type { MascotMood } from '../../game/mascotTypes';
import { copyText, shareUrl } from '../../lib/telegram';
import type { ChallengeInfo, Profile, Quest, WorkoutResult } from '../../lib/types';
import type { ExerciseKey, Mode, SetSummary } from '../../game/trainUtils';
import { ModalShell, StatTile } from './ModalShell';

type TranslateFn = (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;

interface Props {
  tr: TranslateFn;
  summary: SetSummary;
  mode: Mode;
  ex: ExerciseKey;
  profile: Profile | null;
  workoutResult: WorkoutResult | null;
  finishing: boolean;
  manualSyncOk: boolean;
  sendingPending: boolean;
  mainQuest: Quest | undefined;
  modalGoalProgress: number;
  rewardClaimed: boolean;
  setRewardClaimed: Dispatch<SetStateAction<boolean>>;
  claimingReward: boolean;
  setClaimingReward: Dispatch<SetStateAction<boolean>>;
  claimQuest: (code: string) => Promise<boolean>;
  challenge: ChallengeInfo | null;
  targetReps: number;
  createdChallenge: ChallengeInfo | null;
  creatingChallenge: boolean;
  setCreatedChallenge: Dispatch<SetStateAction<ChallengeInfo | null>>;
  setCreatingChallenge: Dispatch<SetStateAction<boolean>>;
  createChallenge: (workoutId: string) => Promise<ChallengeInfo | null>;
  copied: boolean;
  setCopied: Dispatch<SetStateAction<boolean>>;
  calDone: boolean;
  setCalDone: Dispatch<SetStateAction<boolean>>;
  calSaving: boolean;
  setCalSaving: Dispatch<SetStateAction<boolean>>;
  calibrate: (push: number, squat: number, situp: number) => Promise<boolean>;
  exNameOf: (key: string, full?: boolean) => string;
  finalMascot: { mood: MascotMood; line: string };
  searchCal: string | undefined;
  startAnotherSet: () => void;
  onSyncPendingNow: () => void;
  go: (to: string) => void;
}

export function WorkoutResultModal({
  tr, summary, mode, ex, profile, workoutResult, finishing, manualSyncOk, sendingPending,
  mainQuest, modalGoalProgress, rewardClaimed, setRewardClaimed, claimingReward, setClaimingReward, claimQuest,
  challenge, targetReps, createdChallenge, creatingChallenge, setCreatedChallenge, setCreatingChallenge,
  createChallenge, copied, setCopied, calDone, setCalDone, calSaving, setCalSaving, calibrate,
  exNameOf, finalMascot, searchCal, startAnotherSet, onSyncPendingNow, go,
}: Props) {
  const challengeEvent = (workoutResult?.challengeEvent ?? null) as
    | { type?: string; coins?: number; xp?: number }
    | null;
  const serverRewardConfirmed = Boolean(
    !finishing && !summary.offline && !summary.rejected && !summary.saveFailed && workoutResult,
  );
  const creditedEvent = serverRewardConfirmed &&
    challengeEvent &&
    (challengeEvent.type === 'opponent_win' || challengeEvent.type === 'draw')
    ? challengeEvent
    : null;
  const creditedCoins = creditedEvent && typeof creditedEvent.coins === 'number' ? creditedEvent.coins : 0;
  const creditedXp = creditedEvent && typeof creditedEvent.xp === 'number' ? creditedEvent.xp : 0;
  const creditedParts: string[] = [];
  if (creditedEvent) {
    if (creditedCoins > 0) creditedParts.push(`+${creditedCoins} ${tr('auto.train.coinsWord', undefined, 'монет')}`);
    if (creditedXp > 0) creditedParts.push(`+${creditedXp} XP`);
  }
  const creditedTitle = creditedEvent?.type === 'draw'
    ? tr('auto.train.challengeDrawTitle', undefined, 'Ничья в вызове!')
    : tr('auto.train.challengeWinTitle', undefined, 'Победа в вызове!');
  const saveBlocked = Boolean(summary.rejected || summary.saveFailed);
  const anotherSetBusy = Boolean(sendingPending || finishing);

  return (
    <ModalShell>
      <div style={{ paddingTop: 64, marginBottom: 2 }}>
        <Mascot size={110} mood={finalMascot.mood} line={finalMascot.line} />
      </div>
      <h2 className="h1 mt8">
        {summary.reps === 0 ? tr('train.resultZero') : mode === 'challenge' ? (summary.reps > targetReps ? tr('auto.train.challengeWinTitle', undefined, 'Победа в вызове!') : summary.reps === targetReps ? tr('auto.train.challengeDrawTitle', undefined, 'Ничья в вызове!') : tr('auto.train.challengeLostTitle', undefined, 'Вызов не покорился')) : tr('train.resultTitle')}
      </h2>

      {summary.reps === 0 ? (
        <>
          {summary.saveFailed && (
            <div className="card mt12" style={{ padding: 13, textAlign: 'start', background: 'rgba(248,113,113,.12)', borderColor: 'rgba(248,113,113,.45)' }}>
              <div className="small" style={{ color: '#fca5a5', lineHeight: 1.45, fontSize: 12.5 }}>
                {tr('train.saveFailedMsg', undefined, 'Результат не сохранён: память браузера недоступна или переполнена, а сервер его не принял. Попробуй ещё раз.')}
              </div>
            </div>
          )}
          <p className="small muted mt12" style={{ fontSize: 14 }}>{tr('train.zeroTip')}</p>
          <button className="btn btn-primary btn-block mt16" disabled={anotherSetBusy} onClick={startAnotherSet}>{tr('train.tryAgain')}</button>
          <button className="btn btn-dark btn-block mt8" onClick={() => go('/')}>{tr('train.toHome')}</button>
        </>
      ) : (
        <>
          {summary.rejected && (
            <div className="card mt12" style={{ padding: 13, textAlign: 'start', background: 'rgba(248,113,113,.12)', borderColor: 'rgba(248,113,113,.45)' }}>
              <div className="small" style={{ color: '#fca5a5', lineHeight: 1.45, fontSize: 12.5 }}>
                {tr('train.rejectedBanner', { n: 1 })}
              </div>
            </div>
          )}
          {summary.saveFailed && (
            <div className="card mt12" style={{ padding: 13, textAlign: 'start', background: 'rgba(248,113,113,.12)', borderColor: 'rgba(248,113,113,.45)' }}>
              <div className="small" style={{ color: '#fca5a5', lineHeight: 1.45, fontSize: 12.5 }}>
                {tr('train.saveFailedMsg', undefined, 'Результат не сохранён: память браузера недоступна или переполнена, а сервер его не принял. Попробуй ещё раз.')}
              </div>
            </div>
          )}

          <div className="grid2 mt12" style={{ gap: 8 }}>
            <StatTile label={tr('train.statReps')} value={String(summary.reps)} accent="#4ade80" />
            <StatTile label={tr('train.statBestSet')} value={String(summary.bestSet)} accent="#7dd3fc" />
            <StatTile label={tr('train.statTime')} value={`${summary.durationSec} ${tr('common.sec')}`} />
            <StatTile label={tr('train.statQuality')} value={`${summary.qualityPct}%`} accent="#fcd34d" />
          </div>

          <div className="row center mt12" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
            {!saveBlocked && (workoutResult?.xpGained ?? 0) > 0 && <span className="chip chip-green">+{workoutResult?.xpGained} XP</span>}
            {!saveBlocked && (workoutResult?.coinsGained ?? 0) > 0 && <span className="chip chip-gold">+{workoutResult?.coinsGained} {tr('auto.train.coinsWord', undefined, 'монет')}</span>}
            {finishing && <span className="chip chip-blue">{tr('train.savingOnServer')}</span>}
            {manualSyncOk && !saveBlocked && !summary.offline && !workoutResult && <span className="chip chip-green">{tr('train.sentOk')}</span>}
            {!saveBlocked && !summary.offline && !finishing && workoutResult && !workoutResult.xpGained && (
              <span className="chip chip-green">{tr('auto.train.savedOnServer', undefined, 'Записано на сервере ✓')}</span>
            )}
          </div>

          {summary.offline && !saveBlocked && (
            <div className="card mt12" style={{ padding: 13, textAlign: 'start', background: 'rgba(34,197,94,.10)', borderColor: 'rgba(74,222,128,.38)' }}>
              <div className="small" style={{ color: '#bbf7d0', lineHeight: 1.4, fontSize: 12.5 }}>
                {tr('train.offlineQueueMsg')}
              </div>
              <button
                className="btn btn-primary btn-block mt12"
                disabled={sendingPending}
                onClick={() => onSyncPendingNow()}
              >
                {sendingPending ? tr('train.sendingNow') : tr('train.sendNow')}
              </button>
            </div>
          )}

          {(workoutResult || mainQuest) && !saveBlocked && (
            <div className="card mt12" style={{ textAlign: 'start', padding: 14, background: 'rgba(255,255,255,.03)' }}>
              <div className="row between small">
                <span className="bold">{tr('train.streakDaysLabel', { n: workoutResult?.profile?.streakCurrent ?? profile?.streakCurrent ?? 0 })}</span>
                {workoutResult?.streakToday && <span className="chip chip-green">{tr('train.streakSaved')}</span>}
              </div>
              {mainQuest && (
                <div className="mt12">
                  <div className="row between small muted"><span>{tr('train.dailyGoalLabel')}</span><span>{modalGoalProgress} / {mainQuest.target}</span></div>
                  <div className="bar bar-gold mt8"><i style={{ width: `${Math.min(100, (modalGoalProgress / Math.max(1, mainQuest.target)) * 100)}%` }} /></div>
                </div>
              )}
              {mainQuest && mainQuest.completed && !mainQuest.claimed && !rewardClaimed && (
                <button
                  className="btn btn-gold btn-block mt12"
                  style={{ fontSize: 15, padding: '13px 16px', boxShadow: '0 0 24px rgba(251,191,36,.28)' }}
                  disabled={claimingReward}
                  onClick={async () => { setClaimingReward(true); const ok = await claimQuest('main'); setClaimingReward(false); if (ok) setRewardClaimed(true); }}
                >
                  {claimingReward ? tr('home.claiming') : tr('auto.train.claimRewardCoins', { xp: mainQuest.xpReward, coins: mainQuest.coinReward }, 'Забрать награду +{xp} XP +{coins} монет')}
                </button>
              )}
              {((mainQuest?.completed && mainQuest?.claimed) || rewardClaimed) && (
                <div className="mt12"><span className="chip chip-green">{tr('train.rewardReceived')}</span></div>
              )}
            </div>
          )}

          {mode === 'challenge' && !summary.rejected && (
            <div className="card mt12" style={{ padding: 14, background: summary.reps > targetReps ? 'rgba(34,197,94,.12)' : 'rgba(251,191,36,.08)' }}>
              <div className="bold" style={{ fontSize: 16 }}>{tr('auto.train.challengeScoreLine', { my: summary.reps, name: challenge?.creatorName || tr('auto.train.friendFallback', undefined, 'друга'), target: targetReps }, 'Ты: {my} · Результат {name}: {target}')}</div>
              {creditedEvent ? (
                <div className="small mt8" style={{ color: '#86efac' }}>
                  {creditedTitle}{creditedParts.length > 0 ? ` · ${creditedParts.join(' · ')}` : ''}
                </div>
              ) : summary.reps > targetReps ? null : summary.reps === targetReps ? (
                <div className="small mt8" style={{ color: '#fde68a' }}>{tr('auto.train.challengeDrawHint', undefined, 'Ничья! Чтобы победить, нужно хотя бы одно повторение больше.')}</div>
              ) : (
                <div className="small mt8" style={{ color: '#fca5a5' }}>{tr('auto.train.challengeMissingReps', { n: targetReps - summary.reps }, 'До рекорда не хватило {n} повторений')}</div>
              )}
            </div>
          )}

          {mode !== 'challenge' && !saveBlocked && workoutResult?.workoutId && (
            <div className="card mt12" style={{ textAlign: 'start', padding: 14, borderColor: 'rgba(74,222,128,.45)', background: 'rgba(34,197,94,.08)' }}>
              {!createdChallenge ? (
                <button
                  className="btn btn-primary btn-block"
                  disabled={creatingChallenge}
                  onClick={async () => {
                    if (!workoutResult.workoutId) return;
                    setCreatingChallenge(true);
                    const chal = await createChallenge(workoutResult.workoutId);
                    setCreatingChallenge(false);
                    if (chal) setCreatedChallenge(chal);
                  }}
                >
                  {creatingChallenge ? tr('auto.train.creatingChallenge', undefined, 'Создаём вызов…') : `${tr('auto.train.challengeFriendWithResult', undefined, 'Бросить вызов другу с этим результатом')} (${summary.reps})`}
                </button>
              ) : (
                <>
                  <div className="row mt8" style={{ gap: 8 }}>
                    <button
                      className="btn btn-primary"
                      style={{ flex: 2 }}
                      onClick={() => {
                        const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}&mode=fullscreen`;
                        shareUrl(link, tr('auto.train.shareChallengeText', { n: summary.reps, ex: exNameOf(ex, true).toLowerCase() }, 'Я сделал {n} {ex} с камерой в Pushup Battle! Сможешь больше? Проверь на камере!'));
                      }}
                    >{tr('auto.train.sendToTelegram', undefined, 'Отправить в Telegram')}</button>
                    <button
                      className="btn btn-outline"
                      style={{ flex: 1 }}
                      onClick={async () => {
                        const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}&mode=fullscreen`;
                        const ok = await copyText(link);
                        if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2200); }
                      }}
                    >{copied ? tr('common.copied') : tr('common.copy')}</button>
                  </div>
                </>
              )}
            </div>
          )}

          <details className="mt12" style={{ textAlign: 'start' }} open={searchCal === '1' ? true : undefined}>
            <summary style={{ cursor: 'pointer', textAlign: 'center', fontSize: 12.5, color: '#94a3b8', fontWeight: 700, padding: '6px 0' }}>
              {tr('train.detailsShareCal')}
            </summary>
            <div className="col mt8" style={{ gap: 10 }}>

              <div className="card" style={{ padding: 14, borderColor: 'rgba(56,189,248,.4)' }}>
                {calDone ? (
                  <div className="bold small center" style={{ color: '#4ade80', textAlign: 'center' }}>{tr('auto.train.goalsCalibratedOk', undefined, 'Готово! Цели подстроены под тебя ✓')}</div>
                ) : (
                  <button
                    className="btn btn-secondary btn-block"
                    disabled={calSaving}
                    onClick={async () => {
                      const base = summary.bestSet || summary.reps;
                      setCalSaving(true);
                      const p = profile?.baselines;
                      const ok = await calibrate(
                        ex === 'push' ? base : (p?.push || 10),
                        ex === 'squat' ? base : (p?.squat || 10),
                        ex === 'situp' ? base : (p?.situp || 10),
                      );
                      setCalSaving(false);
                      if (ok) setCalDone(true);
                    }}
                  >{calSaving ? tr('auto.train.calibrating', undefined, 'Настраиваем…') : tr('train.calBaseBtn', { n: summary.bestSet })}</button>
                )}
              </div>
            </div>
          </details>

          <div className="col mt16" style={{ gap: 8 }}>
            <button className="btn btn-primary btn-block" disabled={anotherSetBusy} onClick={startAnotherSet}>{tr('train.anotherSet')}</button>
            <button className="btn btn-dark btn-block" onClick={() => go('/')}>{tr('train.toHome')}</button>
          </div>
        </>
      )}
    </ModalShell>
  );
}
