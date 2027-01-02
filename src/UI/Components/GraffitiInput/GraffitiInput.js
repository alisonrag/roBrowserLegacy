/**
 * UI/Components/GraffitiInput/GraffitiInput.js
 *
 * Graffiti (Rogue's Scribble) text input window, matching the official
 * desktop client's UIGraffiStrboxWnd (WID_GRAFFISTRBOXWND).
 *
 * This file is part of ROBrowser, (http://www.robrowser.com/).
 */

import Renderer from 'Renderer/Renderer.js';
import KEYS from 'Controls/KeyEventHandler.js';
import PACKET from 'Network/PacketStructure.js';
import TextEncoding from 'Utils/CodepageManager.js';
import UIManager from 'UI/UIManager.js';
import GUIComponent from 'UI/GUIComponent.js';
import 'UI/Elements/Elements.js';
import htmlText from './GraffitiInput.html?raw';
import cssText from './GraffitiInput.css?raw';

/**
 * Create GraffitiInput component
 */
const GraffitiInput = new GUIComponent('GraffitiInput', cssText);

GraffitiInput.render = () => htmlText;

/**
 * Modal dialog: block scene interaction and capture keyboard input
 */
GraffitiInput.mouseMode = GUIComponent.MouseMode.FREEZE;
GraffitiInput.needFocus = true;
GraffitiInput.captureKeyEvents = true;

/** @type {{skillId: number, level: number, x: number, y: number}|null} */
let _target = null;

/** Last accepted input value and selection, used to preserve unedited text on over-budget edits. */
let _lastValue = '';
let _lastSelStart = 0;
let _lastSelEnd = 0;

/** Guard against re-entering beforeinput/input while applying a clipped edit. */
let _applyingEdit = false;

/**
 * Compute UTF-8 byte length of a string.
 *
 * @param {string} str
 * @return {number}
 */
function utf8ByteLength(str) {
	return TextEncoding.encode(String(str || ''), 'utf-8').length;
}

/**
 * Trim a string by full Unicode code points so its UTF-8 encoding fits
 * within maxBytes.
 *
 * @param {string} str
 * @param {number} maxBytes
 * @return {string}
 */
function fitUtf8Bytes(str, maxBytes) {
	let used = 0;
	let out = '';

	for (const ch of String(str || '')) {
		const len = utf8ByteLength(ch);
		if (used + len > maxBytes) {
			break;
		}
		out += ch;
		used += len;
	}

	return out;
}

/**
 * Normalize pasted or inserted text to single-line text, matching how single-line
 * `<input>` elements convert embedded line breaks to spaces.
 *
 * @param {string} str
 * @return {string}
 */
function normalizeSingleLine(str) {
	return String(str || '')
		.replace(/[\r\n]+$/, '')
		.replace(/\r\n|[\r\n]/g, ' ');
}

/**
 * Record the current accepted input value and selection range.
 *
 * @param {HTMLInputElement} input
 */
function saveSnapshot(input) {
	_lastValue = input.value;
	_lastSelStart = input.selectionStart ?? _lastValue.length;
	_lastSelEnd = input.selectionEnd ?? _lastValue.length;
}

/**
 * Replace the range [start, end] in `input` with `text`.
 * When `undoable` is true, uses an undo-aware editing command so native
 * Undo/Redo works for pre-edit interceptions. When `undoable` is false,
 * updates the value directly without pushing a separate undo entry.
 *
 * @param {HTMLInputElement} input
 * @param {number} start
 * @param {number} end
 * @param {string} text
 * @param {boolean} [undoable=true]
 */
function replaceSelectionUndoAware(input, start, end, text, undoable = true) {
	const expected = input.value.slice(0, start) + text + input.value.slice(end);
	_applyingEdit = true;
	try {
		input.focus();
		input.setSelectionRange(start, end);
		const usedExec =
			undoable &&
			typeof document.execCommand === 'function' &&
			(text.length > 0 ? document.execCommand('insertText', false, text) : document.execCommand('delete', false));
		if (!usedExec || input.value !== expected) {
			if (!usedExec && typeof input.setRangeText === 'function') {
				input.setRangeText(text, start, end, 'end');
			} else {
				input.value = expected;
				const caret = start + text.length;
				input.setSelectionRange(caret, caret);
			}
		}
	} finally {
		_applyingEdit = false;
	}
	saveSnapshot(input);
}

/**
 * Insert as many full UTF-8 code points from `inserted` as fit between `prefix`
 * and `suffix` without erasing any unedited text.
 *
 * @param {HTMLInputElement} input
 * @param {number} start
 * @param {number} end
 * @param {string} prefix
 * @param {string} inserted
 * @param {string} suffix
 * @param {number} maxBytes
 * @param {boolean} [undoable=true]
 * @return {boolean} true if at least one character was inserted
 */
function applyLimitedInsert(input, start, end, prefix, inserted, suffix, maxBytes, undoable = true) {
	const remaining = maxBytes - utf8ByteLength(prefix) - utf8ByteLength(suffix);
	if (remaining <= 0) {
		return false;
	}
	const clipped = fitUtf8Bytes(normalizeSingleLine(inserted), remaining);
	if (!clipped.length) {
		return false;
	}
	replaceSelectionUndoAware(input, start, end, clipped, undoable);
	return true;
}

/**
 * Enforce the active packet's UTF-8 byte budget on the input element without
 * erasing unedited text outside the edited range.
 *
 * @param {HTMLInputElement} input
 * @return {boolean} true if the input value already fit without adjustment
 */
function enforceByteLimit(input) {
	const maxBytes = PACKET.CZ.USE_SKILL_TOGROUNDMoreInfo.getMaxContentsBytes();
	if (utf8ByteLength(input.value) <= maxBytes) {
		saveSnapshot(input);
		return true;
	}

	const prefix = _lastValue.slice(0, _lastSelStart);
	const suffix = _lastValue.slice(_lastSelEnd);
	if (
		input.value.startsWith(prefix) &&
		input.value.endsWith(suffix) &&
		input.value.length >= prefix.length + suffix.length
	) {
		const replaceStart = prefix.length;
		const replaceEnd = input.value.length - suffix.length;
		const inserted = input.value.slice(replaceStart, replaceEnd);
		if (applyLimitedInsert(input, replaceStart, replaceEnd, prefix, inserted, suffix, maxBytes, false)) {
			return false;
		}
	}

	if (utf8ByteLength(_lastValue) <= maxBytes) {
		const selStart = _lastSelStart;
		const selEnd = _lastSelEnd;
		replaceSelectionUndoAware(input, 0, input.value.length, _lastValue, false);
		input.setSelectionRange(selStart, selEnd);
		saveSnapshot(input);
	} else {
		replaceSelectionUndoAware(input, 0, input.value.length, fitUtf8Bytes(input.value, maxBytes), false);
	}
	return false;
}

/**
 * Submit entered text and close window
 */
function submit() {
	const root = GraffitiInput.getRoot();
	const input = root.querySelector('.input');
	if (input && !enforceByteLimit(input)) {
		input.focus();
		return;
	}
	const text = input ? input.value : '';
	const target = _target;

	GraffitiInput.remove();

	if (target) {
		GraffitiInput.onSubmit(target.skillId, target.level, target.x, target.y, text);
	}
}

/**
 * Cancel and close window
 */
function cancel() {
	GraffitiInput.remove();
}

/**
 * Initialize GUI
 */
GraffitiInput.init = function init() {
	const root = this.getRoot();

	this.draggable(root.querySelector('.titlebar'));

	const container = root.querySelector('#GraffitiInput');
	if (container) {
		container.addEventListener('contextmenu', e => {
			e.preventDefault();
			e.stopImmediatePropagation();
		});
	}

	const input = root.querySelector('.input');
	if (input) {
		let composing = false;
		const syncSelection = () => {
			if (!composing && utf8ByteLength(input.value) <= PACKET.CZ.USE_SKILL_TOGROUNDMoreInfo.getMaxContentsBytes()) {
				saveSnapshot(input);
			}
		};

		input.addEventListener('mousedown', e => e.stopImmediatePropagation());
		input.addEventListener('select', syncSelection);
		input.addEventListener('keyup', syncSelection);
		input.addEventListener('mouseup', syncSelection);
		input.addEventListener('beforeinput', e => {
			if (_applyingEdit || e.isComposing || composing || !e.inputType || !e.inputType.startsWith('insert')) {
				return;
			}
			const rawInserted = e.data ?? e.dataTransfer?.getData('text/plain') ?? null;
			if (rawInserted === null) {
				return;
			}
			const inserted = normalizeSingleLine(rawInserted);
			const start = input.selectionStart ?? input.value.length;
			const end = input.selectionEnd ?? input.value.length;
			const prefix = input.value.slice(0, start);
			const suffix = input.value.slice(end);
			const maxBytes = PACKET.CZ.USE_SKILL_TOGROUNDMoreInfo.getMaxContentsBytes();
			if (utf8ByteLength(prefix) + utf8ByteLength(inserted) + utf8ByteLength(suffix) > maxBytes) {
				e.preventDefault();
				applyLimitedInsert(input, start, end, prefix, inserted, suffix, maxBytes, true);
			}
		});
		input.addEventListener('input', e => {
			if (!_applyingEdit && !e.isComposing && !composing) {
				enforceByteLimit(input);
			}
		});
		input.addEventListener('compositionstart', () => {
			composing = true;
			saveSnapshot(input);
		});
		input.addEventListener('compositionend', () => {
			composing = false;
			enforceByteLimit(input);
		});
	}

	const okBtn = root.querySelector('.btn.ok');
	if (okBtn) {
		okBtn.addEventListener('click', submit);
	}

	const cancelBtn = root.querySelector('.btn.cancel');
	if (cancelBtn) {
		cancelBtn.addEventListener('click', cancel);
	}
};

/**
 * Position window and focus text input when shown
 */
GraffitiInput.onAppend = function onAppend() {
	this._host.style.left = `${Math.floor((Renderer.width - 280) / 2)}px`;
	this._host.style.top = `${Math.floor((Renderer.height - 120) / 2)}px`;

	const root = this.getRoot();
	const input = root.querySelector('.input');
	if (input) {
		input.maxLength = PACKET.CZ.USE_SKILL_TOGROUNDMoreInfo.getMaxContentsBytes();
		input.value = '';
		saveSnapshot(input);
		input.focus();
	}
};

/**
 * Clean up state when closed
 */
GraffitiInput.onRemove = function onRemove() {
	_target = null;
	_lastValue = '';
	_lastSelStart = 0;
	_lastSelEnd = 0;

	const root = this.getRoot();
	const input = root.querySelector('.input');
	if (input) {
		input.value = '';
	}
};

/**
 * Handle Enter / Escape and protect editable input
 *
 * @param {object} event
 * @return {boolean}
 */
GraffitiInput.onKeyDown = function onKeyDown(event) {
	if (event.which === KEYS.ENTER) {
		submit();
		event.preventDefault();
		event.stopImmediatePropagation();
		return false;
	}
	if (event.which === KEYS.ESCAPE) {
		cancel();
		event.preventDefault();
		event.stopImmediatePropagation();
		return false;
	}
	if (this.isEditableFocused()) {
		event.stopImmediatePropagation();
		return true;
	}
	return true;
};

/**
 * Open the Graffiti input window for a target ground cell
 *
 * @param {number} skillId
 * @param {number} level
 * @param {number} x
 * @param {number} y
 */
GraffitiInput.open = function open(skillId, level, x, y) {
	_target = { skillId, level, x, y };

	if (!this._host || !this._host.isConnected) {
		this.append();
	} else {
		const input = this.getRoot().querySelector('.input');
		if (input) {
			input.focus();
		}
	}
};

/**
 * Callback overridden by MapEngine/Skill.js
 *
 * @param {number} skillId
 * @param {number} level
 * @param {number} x
 * @param {number} y
 * @param {string} text
 */
GraffitiInput.onSubmit = function onSubmit() {};

/**
 * Register component and export
 */
export default UIManager.addComponent(GraffitiInput);
