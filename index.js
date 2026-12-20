const { actions, log, util } = require('vortex-api');

// Vortex shows: customFileName || logicalFileName || fileName || name.
// customFileName is the same attribute the mod list's rename feature writes, and
// it is the only one that is safe to change: logicalFileName and fileName are used
// to match mod rules and dependencies.
const CUSTOM_NAME = 'customFileName';

// Records the name this extension wrote, which separates it from a user's rename.
// Vortex keeps customFileName when a mod is updated, so without this record a name
// such as "Foo-1.0" would stay on the mod after it is updated to 2.0.
const AUTO_NAME = 'cleanModNamesAutoName';

// The file name and version a renamed mod had before an update. It only exists between
// the install and did-install-mod, where it is used to refresh the name and removed.
const PREVIOUS = 'cleanModNamesPrevious';

const ARCHIVE_EXTENSION = /\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz)$/i;
// The digit check keeps version-like names intact: "Mod v1.001" is not an archive part.
const SPLIT_ARCHIVE_PART = /(?<!\d)\.001$/;

function stripArchiveExtensions(name) {
  let current = name.trim();
  let stripped = false;
  for (; ;) {
    const next = current.replace(ARCHIVE_EXTENSION, '').replace(SPLIT_ARCHIVE_PART, '').trim();
    if (next === current) {
      break;
    }
    current = next;
    stripped = true;
  }
  // A name that is nothing but an extension (".zip") is left as it is.
  return stripped && current !== '' ? current : name;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Replaces a whole occurrence only: "1.1" is not found in "1.1.2", "11.1" or "1.1b".
function replaceWhole(name, oldText, newText) {
  const before = /^\d/.test(oldText) ? '(?<!\\d|\\d\\.)' : '(?<![\\p{L}\\d])';
  const pattern = new RegExp(`${before}${escapeRegExp(oldText)}(?![\\p{L}\\d]|\\.\\d)`, 'giu');
  return name.replace(pattern, () => newText);
}

function normalizeVersion(version) {
  return String(version ?? '').trim().replace(/^v(?=\d)/i, '');
}

// The ways an author may write one version: 2.0.0, 2.0 and 2, longest first.
function versionSpellings(version) {
  const short = version.replace(/(?:\.0+)+$/, '');
  return [...new Set([version, `${short}.0.0`, `${short}.0`, short])]
    .sort((lhs, rhs) => rhs.length - lhs.length);
}

// Brings a name the user set up to date after the mod was updated.
function refreshName(name, previous, attributes) {
  // The old file name inside the name is replaced as a whole. This comes first because
  // file names can also contain a game version, which the mod version says nothing about.
  const oldFile = stripArchiveExtensions(previous.fileName || '');
  const newFile = stripArchiveExtensions(attributes.logicalFileName || '');
  if (/\d/.test(oldFile) && newFile !== '' && oldFile !== newFile) {
    const updated = replaceWhole(name, oldFile, newFile);
    if (updated !== name) {
      return updated;
    }
  }

  const oldVersion = normalizeVersion(previous.version);
  const newVersion = normalizeVersion(attributes.version);
  if (!/^\d/.test(oldVersion) || !/^\d/.test(newVersion) || oldVersion === newVersion) {
    return name;
  }
  for (const spelling of versionSpellings(oldVersion)) {
    if (spelling.includes('.')) {
      const updated = replaceWhole(name, spelling, newVersion);
      if (updated !== name) {
        return updated;
      }
    } else {
      // A lone number can mean anything ("Witcher 3"), so it has to be marked as a version.
      const pattern = new RegExp(`(?<!\\p{L})(v|version )${escapeRegExp(spelling)}(?![\\p{L}\\d]|\\.\\d)`, 'giu');
      return name.replace(pattern, (match, prefix) => prefix + newVersion);
    }
  }
  return name;
}

// Returns the attribute changes a mod needs, or undefined if it needs none.
function planChanges(attributes) {
  const custom = attributes[CUSTOM_NAME];
  const autoName = attributes[AUTO_NAME];
  const baseName = attributes.logicalFileName || attributes.fileName || attributes.name;

  if (custom && custom !== autoName) {
    // The name was set by the user or another extension: remove the extension
    // and, after an update, replace the old version.
    const stripped = stripArchiveExtensions(custom);
    const previous = attributes[PREVIOUS];
    const cleaned = previous ? refreshName(stripped, previous, attributes) : stripped;
    if (cleaned !== custom) {
      return { [CUSTOM_NAME]: cleaned, [AUTO_NAME]: undefined };
    }
    return autoName !== undefined ? { [AUTO_NAME]: undefined } : undefined;
  }

  if (!baseName) {
    return undefined;
  }

  const cleaned = stripArchiveExtensions(baseName);
  if (cleaned === baseName) {
    // Nothing to clean, so any earlier automatic name is no longer needed.
    return custom || autoName !== undefined
      ? { [CUSTOM_NAME]: undefined, [AUTO_NAME]: undefined }
      : undefined;
  }
  return cleaned === custom ? undefined : { [CUSTOM_NAME]: cleaned, [AUTO_NAME]: cleaned };
}

function changesToActions(gameId, modId, mod) {
  // A collection's customFileName is its title, and core Vortex reads it as such.
  if (mod?.attributes === undefined || mod.state !== 'installed' || mod.type === 'collection') {
    return [];
  }
  const changes = planChanges(mod.attributes) ?? {};
  if (mod.attributes[PREVIOUS] !== undefined) {
    changes[PREVIOUS] = undefined;
  }
  return Object.keys(changes).map(key => actions.setModAttribute(gameId, modId, key, changes[key]));
}

function cleanInstalledMod(api, gameId, modId) {
  const mod = api.getState().persistent.mods?.[gameId]?.[modId];
  const changes = changesToActions(gameId, modId, mod);
  if (changes.length > 0) {
    util.batchDispatch(api.store, changes);
  }
}

function main(context) {
  // Runs when Vortex builds the new mod's attributes during an update. It carries the record
  // over and, for a name the user set, keeps what is needed to find the old version in it.
  context.registerAttributeExtractor(25, input => {
    const previous = input?.previous;
    const autoName = previous?.[AUTO_NAME];
    const result = {};
    if (autoName !== undefined) {
      result[AUTO_NAME] = autoName;
    }
    if (previous?.[CUSTOM_NAME] && previous[CUSTOM_NAME] !== autoName) {
      result[PREVIOUS] = { fileName: previous.logicalFileName, version: previous.version };
    }
    return Promise.resolve(result);
  });

  context.once(() => {
    context.api.events.on('did-install-mod', (gameId, archiveId, modId) => {
      try {
        cleanInstalledMod(context.api, gameId, modId);
      } catch (err) {
        log('warn', 'clean-mod-names: failed to clean mod name', { gameId, modId, error: err.message });
      }
    });
  });

  return true;
}

module.exports = { default: main };
