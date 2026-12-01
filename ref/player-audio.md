---
title: 播放器与音频引擎
outline: [2, 4]
---

# 🎵 播放器与音频引擎

插件可以与 EchoMusic 的播放系统深度集成。本文档涵盖播放控制、播放队列、自定义音源、歌词系统和音频频谱。

> ℹ️ FFmpeg 引擎高级控制（EQ/空间音效/IR/设备/渐变/引擎事件等）属于内部 API，不在插件范围内。核心开发参考请见 [内部 API 参考 →](../internal-api/audio-engine)。

---

## 播放控制（ctx.player）

`ctx.player` 提供了操作播放器的完整 API。

### 播放状态（computed 属性，只读响应式）

| 属性 | 类型 | 说明 |
|------|:--:|------|
| `currentTrack` | `computed` | 当前正在播放的歌曲对象 |
| `currentTrackId` | `computed` | 当前歌曲 ID |
| `currentTime` | `computed` | 当前播放进度（秒），播放引擎最近推送的离散值 |
| `duration` | `computed` | 歌曲总时长（秒） |
| `isPlaying` | `computed` | 是否正在播放 |
| `isLoading` | `computed` | 是否加载中 |
| `playbackState` | `computed` | 播放展示状态：`loading` / `playing` / `paused` / `ended` / `error` |
| `playbackTargetTrackId` | `computed` | 播放器目标歌曲 ID（即将播放的歌曲） |
| `playbackRate` | `computed` | 播放速率（0.5-3.0） |
| `volume` | `computed` | 音量（0-100） |
| `playMode` | `computed` | 播放模式 |

```js
export function activate(ctx) {
  // 响应式监听播放进度
  ctx.vue.watch(
    () => ctx.player.currentTime,
    (time) => {
      if (Math.floor(time) % 10 === 0) {
        console.log(`已播放 ${Math.floor(time)} 秒`);
      }
    }
  );

  // 监听歌曲切换
  ctx.vue.watch(
    () => ctx.player.currentTrackId,
    (newId, oldId) => {
      if (newId !== oldId) {
        console.log("歌曲已切换：", ctx.player.currentTrack?.title);
      }
    }
  );
}
```

### 播放控制（函数）

| 方法 | 说明 |
|------|------|
| `play(trackId?, options?)` | 播放指定歌曲（`options?: {autoPlay?, sourceQueueId?}`）或恢复播放 |
| `pause()` | 暂停播放 |
| `toggle()` | 播放 / 暂停切换 |
| `prev()` | 队列内上一首 |
| `next()` | 队列内下一首 |
| `stop()` | 停止播放 |
| `seek(time)` | 跳转到指定时间（秒） |
| `setVolume(vol)` | 设置音量（0-100） |
| `setPlaybackRate(rate)` | 设置播放速率（0.5-3.0） |
| `setPlayMode(mode)` | 设置播放模式 |
| `setAudioQuality(q)` | 设置音频品质 |
| `setAudioEffect(e)` | 设置音效 |
| `playTrack(trackId, options?)` | 按 ID 播放指定歌曲 |
| `playSong(song, opts?)` | 播放歌曲对象（入队并播放） |
| `playNext(song, opts?)` / `playLast(song, opts?)` | 把歌曲插播到当前之后 / 末尾 |
| `replaceQueueAndPlay(songs, options?)` | 替换队列并播放 |
| `dislikePersonalFm()` | 私人 FM 点"不喜欢" |
| `toggleLyricView(open?)` | 切换歌词视图 |

```js
// 5 秒后跳转到副歌
ctx.player.seek(90);

// 设置音量和速率
ctx.player.setVolume(80);
ctx.player.setPlaybackRate(1.0);

// 循环模式
ctx.player.setPlayMode("loop");

// 按 ID 播放指定歌曲
ctx.player.playTrack("song_001");
```

---

## 播放队列管理

`ctx.playlist` 提供对播放队列的完整控制，支持**多队列**模型（`queues` 为全部队列，`activeQueue` 为当前生效队列；操作缺省作用于 active 队列）。

| API | 说明 |
|-----|------|
| `getActiveQueue()` | 获取当前生效队列 |
| `getQueue(queueId)` / `getQueueSongs(queueId?)` | 获取指定队列 / 其歌曲列表 |
| `queues` / `activeQueue` | 全部队列 / 当前队列（computed） |
| `setActiveQueue(queueId)` | 切换生效队列 |
| `append(songs, options?)` | 追加歌曲到队尾 |
| `remove(songId, queueId?)` | 移除指定歌曲 |
| `clear(queueId?)` | 清空队列 |
| `replace(songs, options?)` | 替换整个队列 |
| `reorder(fromIndex, toIndex, queueId?)` | 重排歌曲位置 |
| `playNext(song, options?)` | 插播（下一首优先播放） |
| `playSong(song, options?)` / `playLast(song, options?)` | 播放歌曲对象 / 追加到末尾 |
| `enqueuePlayNext(songId)` / `enqueuePlayNextSequential(songId)` | 按 ID 插播（覆盖式 / 顺序排队） |
| `replaceAndPlay(songs, options?)` | 替换队列并播放 |

```js
// 追加歌曲到队列
ctx.playlist.append([{ id: "001", title: "歌名", artist: "歌手" }]);

// 插播（下一首播放）
ctx.playlist.playNext({ id: "urgent", title: "紧急插播" });

// 清空后替换
ctx.playlist.clear();
ctx.playlist.replace(recommendedSongs);
```

---

## 音频频谱

> 需要 capability：`audioSpectrum: true`

`ctx.audio.spectrum` 提供实时 FFT 频谱数据。

| API | 说明 | 详见 |
|-----|------|:--:|
| `getStatus()` | 获取捕获状态 | [音频频谱 →](./audio-spectrum) |
| `getSnapshot()` | 单帧频谱快照 | [音频频谱 →](./audio-spectrum) |
| `subscribe(opts, cb)` | 实时订阅频谱数据 | [音频频谱 →](./audio-spectrum) |

---

## 歌词系统

### 读取歌词状态

```js
// ctx.lyric 等价于 ctx.stores.lyric
const currentLine = ctx.lyric.currentLine;   // 当前高亮的歌词行
const allLines = ctx.lyric.lines;            // 所有歌词行
const timeOffset = ctx.lyric.timeOffset;     // 时间偏移（秒）
```

### 注册歌词解析器

> 需要 capability：`lyrics: true`

```js
ctx.lyrics.registerResolver({
  id: "my-lyrics-source",        // 解析器唯一 ID
  order: 200,                    // 优先级（升序执行，越小越先使用）
  match({ track }) {             // 是否匹配此歌曲
    return Boolean(track?.hash);
  },
  async resolve({ track }) {
    const result = await fetchLyricsFromMySource(track);
    return result?.lyric || null; // 返回 LRC 格式或 null（无法处理）
  },
});
```

| 参数 | 类型 | 必选 | 说明 |
|------|------|:--:|------|
| `id` | `string` | ✅ | 解析器唯一 ID |
| `order` | `number` | ❌ | 优先级，升序执行，**越小越优先** |
| `match({track})` | `function` | ❌ | 判断是否匹配 |
| `resolve({track})` | `async function` | ✅ | 返回 `{ source, lyric }` 或 null |

> `resolve` 返回 `null` 表示无法处理该歌曲，EchoMusic 会尝试下一个解析器。

### 获取/订阅歌词快照

```js
const snapshot = ctx.lyrics.getSnapshot();
console.log(snapshot.lines, snapshot.currentIndex);

ctx.lyrics.onSnapshot((lyric) => {
  console.log("歌词更新：", lyric.lines[lyric.currentIndex]);
});
```

### 发送命令

```js
// 可用命令：toggleTranslation / toggleRomanization /
// lyricOffsetBackward / lyricOffsetForward / lyricOffsetReset / seekForward / seekBackward
ctx.lyrics.command("toggleTranslation");
ctx.lyrics.command("lyricOffsetForward");
```

---

## 歌词视觉效果

> 需要 capability：`lyricEffects: true`

注册自定义歌词视觉动效。页面歌词和桌面歌词均可注册。桌面歌词需要同时声明 `runtime.desktopLyric: true`。详见 [EchoMusicPlugins docs/windows.md](https://github.com/hoowhoami/EchoMusicPlugins/blob/main/docs/windows.md)。

```js
// 页面歌词动效
ctx.lyricEffects.register({
  id: "water",
  title: "水波歌词",
  scope: "page",
  layer: "decorator",
  className: "my-water-lyrics",
  css: `.my-water-lyrics [data-echo-lyric-line] { font-style: italic; }`,
  mount(host) {
    // 可选：创建装饰层（SVG / Canvas）
    return () => { /* 清理 */ };
  },
});

// 桌面歌词动效（需 runtime.desktopLyric: true）
ctx.lyricEffects.register({
  id: "vertical-desktop",
  title: "竖排桌面歌词",
  scope: "desktop",
  layer: "style",
  css: `.desktop-lyric { writing-mode: vertical-rl; }`,
});
```

| 参数 | 类型 | 必选 | 说明 |
|------|------|:--:|------|
| `id` | `string` | ✅ | 动效唯一 ID |
| `title` | `string` | ✅ | 显示名称 |
| `scope` | `string \| string[]` | ✅ | `"page"`（页面歌词）、`"desktop"`（桌面歌词），或两者的数组 |
| `order` | `number` | ❌ | 同一 host 上多个动效的排序 |
| `layer` | `string` | ❌ | `"style"` 或 `"decorator"` |
| `className` | `string` | ❌ | 注入到 host 节点的 CSS class |
| `css` | `string` | ❌ | 注入的全局 CSS |
| `mount(host)` | `function` | ❌ | host 挂载时调用，返回清理函数 |

`mount(host)` 的 `host` 是富接口，除挂载节点外还提供：`getSnapshot()`（快照含逐字歌词、时间轴与外观信息）、`subscribe(fn)`（订阅快照变化）、`setAutoScrollHandler(fn)`（接管自动滚动）、`requestUpdate()`（请求重绘）。

> ℹ️ 桌面歌词窗口是独立渲染进程，与主窗口不共享 JS 内存。需要使用 `ctx.desktopLyric` 判断当前运行环境。

---

## 自定义音源

> 需要 capability：`audioSource: true`

接管特定平台或特定歌曲的音源解析。解析器支持**分阶段接管**（`position`）与**候选加工**（`transform`）：

```js
ctx.player.audioSource.register({
  id: "webdav-audio",
  position: "after-catalog",   // 兜底级别：before-catalog / after-catalog / final-fallback
  order: 100,                  // 同一阶段内升序执行（与 transform 共用）
  match({ track }) {
    return Boolean(track?.hash);
  },
  async resolve({ track, quality }) {
    const url = await resolveWebDAVUrl(track.id, quality);
    return url || null;        // 返回 URL 字符串、Partial<ResolvedAudioSource>，null 表示放弃
  },
  // 可选：对指定阶段产生的每个候选依次加工（可替换、修改或拒绝）
  transform({ source, stage }) {
    if (stage === "cloud") return { ...source, url: source.url.replace("http://", "https://") };
  },
});
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 解析器唯一 ID |
| `order` | `number` | 同一阶段内升序执行，越小越先 |
| `position` | `string` | 兜底级别：`before-catalog` / `after-catalog` / `final-fallback` |
| `match({track, ...})` | `async` | 是否处理该歌曲 |
| `resolve({track, quality, effect, forceReload, position})` | `async` | 返回 URL 字符串、`Partial<ResolvedAudioSource>` 或 null |
| `transformStages` | `string \| string[]` | 限定 transform 处理的阶段（默认全部阶段） |
| `transform({source, stage, ...})` | `async` | 加工候选：返回字符串（替换 URL）、部分字段（合并）或 `false`（拒绝该候选） |

> 解析结果为 `null`/`undefined` 表示保持当前候选，`false` 表示拒绝并继续播放器兜底链。

---

## 下一步

| 文档 | 内容 |
|------|------|
| [音频频谱 →](./audio-spectrum) | 实时 FFT 频谱数据订阅与可视化 |
| [文件存储与数据 →](./filesystem-storage) | 文件系统、KV 存储、外观订阅 |
| [窗口与系统 →](./windows-system) | 浮窗、Now Playing、进程、图标 |
| [API 总览 →](./context-api) | ctx 完整插件 API 速查 |
| [内部 API 参考 →](../internal-api/) | 内部 API（FFmpeg 引擎/桌面歌词等） |
