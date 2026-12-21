<script setup lang="ts">
import { computed } from "vue";
import { useKeyboardDialog } from "../../app/keyboard/vueKeyboard.js";
import { getWebLocale, webT } from "../../i18n/webI18n.js";
import { installation, isOffline } from "../../offline/status.js";
import { formatSize, useOfflineSettings } from "./useOfflineSettings.js";

const vKeyboardDialog = useKeyboardDialog();
const {
  available, ready, connected, partial, pending, busy, retry, progress, feedback,
  difference, postponed, confirmation, request, dismiss, confirm, cancel,
} = useOfflineSettings();
const current = computed(() => installation.value?.current.manifest);
const installedAt = computed(() => installation.value &&
  new Date(installation.value.installedAt).toLocaleString(getWebLocale()));
const disabled = computed(() => !ready.value || Boolean(pending.value || busy.value));
</script>

<template>
  <section
    class="offline-settings"
    aria-labelledby="offline-title"
    :data-mode="isOffline ? 'offline' : 'online'"
    :data-ready="ready"
  >
    <header>
      <h2 id="offline-title">{{ webT("offline.title") }}</h2>
      <span class="connection" :class="{ connected }">
        {{ webT(connected ? "offline.connected" : "offline.disconnected") }}
      </span>
    </header>
    <p v-if="!available">{{ webT("offline.unsupported") }}</p>
    <template v-else>
      <div class="mode-line">
        <div class="mode" role="radiogroup" :aria-label="webT('settings.mode')">
          <button
            v-for="mode in ['online', 'offline'] as const"
            :key="mode"
            type="button"
            role="radio"
            :aria-checked="isOffline === (mode === 'offline')"
            :data-offline="mode"
            :disabled="disabled"
            @click="isOffline !== (mode === 'offline') && request(mode)"
          >{{ webT(`settings.${mode}`) }}</button>
        </div>
        <p>{{ webT(!current ? "offline.intro" : isOffline ? "offline.localHint" : "offline.onlineHint") }}</p>
      </div>
      <dl v-if="current && installation">
        <div>
          <dt>{{ webT("offline.local") }}</dt>
          <dd>{{ current.version }}</dd>
        </div>
        <div>
          <dt>{{ webT("offline.latest") }}</dt>
          <dd>{{ installation.update?.manifest.version ?? current.version }}</dd>
        </div>
        <div>
          <dt>{{ webT("offline.size") }}</dt>
          <dd>{{ webT("offline.files", { count: current.files.length, size: formatSize(current.bytes) }) }}</dd>
        </div>
        <div>
          <dt>{{ webT("offline.saved") }}</dt>
          <dd>{{ installedAt }}</dd>
        </div>
      </dl>
      <p v-else-if="partial && !busy">{{ webT("offline.partial") }}</p>

      <div v-if="difference && !postponed && !busy && !pending" class="actions update">
        <strong>{{ webT("offline.diff", difference) }}</strong>
        <button type="button" class="primary-btn" data-offline="update" @click="request('update')">
          {{ webT("offline.update") }}
        </button>
        <button type="button" class="ghost-btn" data-offline="later" @click="postponed = true">
          {{ webT("offline.later") }}
        </button>
      </div>
      <div
        v-if="pending"
        v-keyboard-dialog="{ close: dismiss }"
        role="alertdialog"
        :aria-label="confirmation"
        class="actions prompt"
      >
        <strong>{{ confirmation }}</strong>
        <button type="button" class="ghost-btn" data-offline="dismiss" @click="dismiss">
          {{ webT("common.cancel") }}
        </button>
        <button type="button" class="primary-btn" data-offline="confirm" @click="confirm">
          {{ webT("offline.confirm") }}
        </button>
      </div>
      <div v-else-if="busy" class="actions">
        <progress
          v-if="progress"
          :max="Math.max(1, progress.total)"
          :value="progress.completed"
          :aria-label="feedback"
        />
        <button
          v-if="busy !== 'check' && busy !== 'clear' && busy !== 'online'"
          type="button"
          class="ghost-btn"
          data-offline="cancel"
          @click="cancel"
        >{{ webT("common.cancel") }}</button>
      </div>
      <div v-else-if="ready" class="actions">
        <button
          v-if="!current"
          type="button"
          class="primary-btn"
          data-offline="download"
          @click="request('download')"
        >{{ webT("offline.download") }}</button>
        <template v-else>
          <button type="button" class="primary-btn" data-offline="check" @click="request('check')">
            {{ webT("offline.check") }}
          </button>
          <button type="button" class="ghost-btn" data-offline="repair" @click="request('repair')">
            {{ webT("offline.repair") }}
          </button>
        </template>
        <button
          v-if="current || partial"
          type="button"
          class="ghost-btn"
          data-offline="clear"
          @click="request('clear')"
        >{{ webT("offline.clear") }}</button>
        <button v-if="retry" type="button" class="ghost-btn" data-offline="retry" @click="request(retry)">
          {{ webT("offline.retry") }}
        </button>
      </div>
      <p v-if="feedback && !pending" class="feedback" role="status">{{ feedback }}</p>
    </template>
  </section>
</template>

<style scoped>
.offline-settings {
  display: grid;
  min-width: 0;
  gap: 16px;
  padding: 18px;
  background: var(--bc-panel);
  border: var(--bc-panel-border-width) solid var(--bc-panel-border);
  border-radius: var(--bc-panel-radius);
  box-shadow: var(--bc-panel-shadow);
}

h2, p, dl, dd {
  margin: 0;
}

h2 {
  font-size: 1.2rem;
}

header, .actions, .mode-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

header {
  justify-content: space-between;
}

p, dt, .connection {
  color: var(--bc-text-muted);
  font-size: 0.88rem;
  line-height: 1.55;
}

.connection::before {
  content: "";
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 7px;
  border-radius: 50%;
  background: currentColor;
}

.connected::before {
  background: #81efad;
}

.mode {
  display: flex;
  border: 1px solid var(--bc-panel-border);
  border-radius: var(--bc-control-radius);
  overflow: hidden;
}

button {
  min-height: 42px;
}

.mode button {
  flex: 1;
  min-width: 88px;
  border: 0;
  color: var(--bc-text);
  background: var(--bc-panel2);
}

.mode button:focus-visible {
  outline-offset: -4px;
}

button:not(:disabled):hover {
  background: var(--bc-control-hover);
}

.mode [aria-checked="true"] {
  color: var(--bc-control-selected-text);
  background: var(--bc-control-selected);
  font-weight: 700;
}

.mode-line p {
  flex: 1 1 300px;
}

dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 205px), 1fr));
  gap: 14px;
  padding-block: 15px;
  border-block: 1px solid var(--bc-panel-border);
}

dd {
  font-size: 0.95rem;
  font-variant-numeric: tabular-nums;
}

strong, progress {
  flex: 1 1 260px;
  min-width: 0;
}

progress {
  accent-color: var(--bc-highlight);
}

.feedback, .update strong {
  color: var(--bc-highlight);
}

@media (max-width: 560px) {
  .offline-settings {
    padding: 14px;
  }

  dl {
    grid-template-columns: 1fr 1fr;
    overflow-wrap: anywhere;
  }

  dd {
    font-size: 0.85rem;
  }

  .mode, .actions strong {
    width: 100%;
    flex-basis: 100%;
  }

  .actions button {
    flex-grow: 1;
  }
}
</style>
