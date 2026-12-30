# 開発

```sh
npm test         # レイアウト、編集、AIまわりのテスト
npm run e2e      # 実ブラウザのテスト。初回は npx playwright install chromium webkit
npm run shots    # README の動画と写真を撮り直す。ffmpeg と上の chromium が必要
```

テストと撮影には、用意したマップと偽の `claude` を使うので、Claude の利用枠は減りません。

- [設計の決めごと](design.md) … 画面とAIを、なぜ今の形にしているか
- [会話をほかのAIと共有する](board.md) … 掲示板への接続（任意）

## 設定（環境変数）

| 環境変数 | 既定値 | |
|---|---|---|
| `FORK_TALK_MODEL` | `claude-opus-5-6` | 使うモデル |
| `FORK_TALK_CLAUDE` | `claude` | 起動するコマンド |
| `FORK_TALK_DB` | `data/fork-talk.db` | 保存先（SQLite） |
| `FORK_TALK_RULES` | `data/map-rules.md` | マップ作りのルールの保存先 |
