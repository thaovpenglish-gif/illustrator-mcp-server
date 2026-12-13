# Hardening notes for this fork

This fork of `illustrator-mcp-server` (based on upstream v1.14.0, commit `bed0671`) limits what the
model can do with your files and network. Upstream behaviour is otherwise unchanged.

## What changed and why

1. **File paths are limited to an allow-list.** Upstream tools accept any absolute path, so the model
   could read any file (for example `manage_datasets` `import_csv` sends CSV lines back) or write
   anywhere your user account can. Now every tool argument that names a file is checked by
   `src/utils/path-policy.ts` before Illustrator is called:

   | Tool | Argument | Access |
   |---|---|---|
   | `open_document` | `path` | read |
   | `place_image` | `file_path` | read |
   | `import_svg_as_editable` | `file_path` | read |
   | `manage_linked_images` | `new_path` (relink) | read |
   | `manage_datasets` | `file_path` (import, import_csv / export) | read / write |
   | `save_document` | `path` (save_as) | write |
   | `export` | `output_path` | write |
   | `export_pdf` | `output_path` | write |
   | `extract_design_tokens` | `output_path` | write |

   The path is made canonical first (`..` removed, symlinks resolved through `realpath`, or through
   the nearest existing parent folder for a new file). It must then be inside an allowed folder, and
   Illustrator gets the canonical path, so `..` and symlinks cannot lead outside. Paths outside the
   allowed folders are refused with an error that names `ILLUSTRATOR_MCP_ALLOWED_DIRS`.
   The server's own temporary files (the script, parameter and result files in the system temp
   folder) do not go through this check, and that temp folder is not an allowed folder.

2. **The update check is off by default.** Upstream asks the npm registry for the newest version at
   every start and pastes the reply into a "Please tell the user…" notice for the model. Now it runs
   only when `ILLUSTRATOR_MCP_UPDATE_CHECK=1`, and the version must be a plain semver string
   (`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`) or it is ignored.

3. **No more `@latest`.** The Claude Code plugin (`plugins/ie3-design-bridge/.mcp.json`) ran
   `npx -y illustrator-mcp-server@latest`, so every start could fetch a new, unreviewed npm build. It
   now pins `illustrator-mcp-server@1.14.0`. Note that this pinned build is the **upstream** npm
   package, without the changes above. To run this hardened code, build it from source (below).

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `ILLUSTRATOR_MCP_ALLOWED_DIRS` | `~/Documents:~/Desktop:~/Downloads:~/Pictures` | Colon-separated absolute folders the tools may read and write. `~` is expanded. When set (non-empty), it replaces the defaults. Relative entries are ignored; if no usable entry is left, every path is refused. |
| `ILLUSTRATOR_MCP_UPDATE_CHECK` | unset (off) | Set to `1` to turn on the startup version check against npm. |
| `ILLUSTRATOR_MCP_NO_UPDATE_CHECK` | unset | Set to `1` to keep the check off, even when `ILLUSTRATOR_MCP_UPDATE_CHECK=1`. |

## Build and run from source (macOS)

Requires Node.js 20 or later.

```sh
cd /ABSOLUTE/PATH/illustrator-mcp-server
npm ci --ignore-scripts
npm run build
```

`npm run build` runs `tsc`, copies `src/jsx` to `dist/jsx`, and then builds `dist/bundle.cjs`
(used only by the `.mcpb` package) with esbuild. The MCP client only needs `dist/index.js`
(the `main` / `bin` entry in `package.json`). If the esbuild step fails because `--ignore-scripts`
skipped esbuild's binary download, `dist/index.js` and `dist/jsx` have already been written and are enough.

MCP client config (for example Claude Desktop's `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "illustrator": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/illustrator-mcp-server/dist/index.js"],
      "env": {
        "ILLUSTRATOR_MCP_ALLOWED_DIRS": "~/Documents/Illustrator:~/Desktop"
      }
    }
  }
}
```

The `env` block is optional. Leave it out to use the default folders.

Run the unit tests with `npm test`. The e2e tests under `test/e2e` need a running Illustrator.

## Known limits

- When `output_path` / `path` is left out, `export`, `export_pdf` and `save_document` pick a new,
  non-conflicting file name next to the open document (or on ~/Desktop). That folder is the one the
  document came from, and it is not checked against the allow-list.
- Hard links and a symlink swapped in between the check and Illustrator's write are not detected.
- Files a document already links to (for example `manage_linked_images` `embed`) are not checked.
