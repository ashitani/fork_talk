# 開発

```sh
npm test         # レイアウト、編集、AIまわりのテスト
npm run e2e      # 実ブラウザのテスト。初回は npx playwright install chromium webkit
npm run shots    # README の動画と写真を撮り直す。ffmpeg と上の chromium が必要
```

テストと撮影には、用意したマップと偽の `claude` を使うので、Claude の利用枠は減りません。

画面のテストは件数が多いので、`npm run e2e -- --reporter=dot` とすると、失敗したものだけ詳しく出ます。

- [設計の決めごと](design.md) … 画面とAIを、なぜ今の形にしているか
- [会話をほかのAIと共有する](board.md) … 掲示板への接続（任意）

## どこに何があるか

直したい機能から、読むファイルを絞るための案内です。ファイルを足したり消したりしたら、ここも直します（`tests/docs.test.ts` が漏れを見つけます）。

画面から地図を変える操作は、`src/commands.ts`（操作の形）→ `server/execute.ts`（実行）→ `server/history.ts`（元に戻す）の順に通ります。

サーバー

| ファイル | 役割 |
|---|---|
| `server/index.ts` | API の入口 |
| `server/db.ts` | 表の形と移行、地図の読み出し |
| `server/execute.ts` | 地図を変える操作の実行 |
| `server/groups.ts` | グループの始まりと終わりの丸、中の線を整える |
| `server/history.ts` | 変更の記録、元に戻す・やり直す |
| `server/ai.ts` | チャットの流れ、分岐・要旨・地図の組み替えなど、AIに頼む仕事 |
| `server/prompts.ts` | AIに渡す指示文と、返事の印の読み取り |
| `server/romaji.ts` | ローマ字で打たれた発言を見分けて、日本語にする（チャット・予約・頼みごとの入口で使う） |
| `server/claude.ts` | 道具なしの `claude` を1回ずつ呼ぶ |
| `server/agent.ts` | 作業マップで動く Claude Code の起動と追跡 |
| `server/models.ts` | いまのアカウントで使えるモデルの一覧 |
| `server/handover.ts` | 長くなった会話を、裏で新しい会話に引き継ぐ |
| `server/permit.ts`、`server/permit-tool.mjs` | Claude Code の許可の問い合わせ |
| `server/work.ts` | 作業の状態、進み具合、確認待ち、「あとで」 |
| `server/resume.ts` | 自動再開と時刻の予約、利用枠の上限、勤務時間の控え |
| `server/awake.ts` | 作業中と予約の前に、Mac のスリープを抑える |
| `server/priority.ts` | 優先のマップと、最初に開くマップ |
| `server/intake.ts` | 頼みごとの受付。近い作業を探して、その会話に続けるか新しい作業にする |
| `server/project.ts` | 作業フォルダと、要件の写し |
| `server/gist.ts` | 要旨の自動更新 |
| `server/rules.ts` | マップ作りのルール |
| `server/usage.ts` | 利用状況の集計と料金の換算 |
| `server/transfer.ts`、`server/import-muse.ts` | 書き出しと読み込み |
| `server/board.ts` | 掲示板への接続 |
| `server/access.ts` | LAN からの接続の制限 |

画面と共通

| ファイル | 役割 |
|---|---|
| `src/types.ts` | サーバーと画面で共有する型と言葉 |
| `src/commands.ts` | 編集操作の形 |
| `src/hours.ts` | 勤務時間の計算と、時刻の書き方 |
| `src/layout/layout.ts`、`src/layout/structure.ts` | カードの配置と、地図の構造 |
| `src/layout/lanes.ts` | 作業マップの列の並べ方 |
| `src/layout/groups.ts` | グループの決まりと、畳んだときの形 |
| `src/layout/fold.ts`、`src/layout/fit.ts`、`src/layout/tween.ts` | 枝の開閉、幅の調整、動き |
| `src/main.tsx`、`src/ui/App.tsx` | 起動と、画面全体・上の帯 |
| `src/ui/MapView.tsx`、`src/ui/Card.tsx`、`src/ui/ghosts.ts` | 地図、カード、提案中のノード |
| `src/ui/Panel.tsx`、`src/ui/Chat.tsx`、`src/ui/drafts.ts` | 横の欄、チャット、書きかけ |
| `src/ui/Work.tsx`、`src/ui/Waiting.tsx` | 作業の状態と追加の画面、確認待ちの一覧 |
| `src/ui/WorkList.tsx` | 作業マップの一覧表示、タグと状態の絞り込み、行き先を決めている頼みごと |
| `src/ui/Hours.tsx` | 勤務時間の設定、帰り支度の勧め、終業後の画面 |
| `src/ui/MapList.tsx`、`src/ui/Usage.tsx` | マップの一覧、利用状況 |
| `src/ui/Dialog.tsx`、`src/ui/Menu.tsx` | 共通の小窓とメニュー |
| `src/ui/mic.ts`、`src/ui/useDictation.ts` | マイクと音声入力 |
| `src/ui/useComposerHeight.ts`、`src/ui/useDragSize.ts`、`src/ui/useSizes.tsx` | 入力欄の高さ、欄の幅、カードの実寸 |
| `src/ui/api.ts`、`src/ui/style.css` | API の呼び出し、見た目 |

テストは `tests/` がサーバーと配置、`e2e/` が実際の画面で、名前は対象に合わせてあります。作業マップなら `tests/work.test.ts` と `e2e/work.spec.ts` です。AIの代わりは `tests/fake-claude.mjs` がします。

## 設定（環境変数）

| 環境変数 | 既定値 | |
|---|---|---|
| `FORK_TALK_MODEL` | `claude-opus-5-6` | 標準のモデル。作業マップの Claude Code にも使う |
| `FORK_TALK_CLAUDE` | `claude` | 起動するコマンド |
| `FORK_TALK_DB` | `data/fork-talk.db` | 保存先（SQLite） |
| `FORK_TALK_PROJECTS` | `..`（このリポジトリと同じ階層） | 作業マップの作業フォルダの置き場。画面で選んだ場所があれば、そちらが優先 |
| `FORK_TALK_RULES` | `data/map-rules.md` | マップ作りのルールの保存先 |
