import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Appearance } from '../shared/protocol';

/**
 * The webview page. The CSP has no connect-src, so the page can't reach any network;
 * scripts need the per-load nonce, styles come only from the extension, and images and fonts are blocked.
 * The script comes from another origin than the page: without `crossorigin`, its errors reach the page without their lines.
 */
export function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri, appearance: Appearance): string {
  const nonce = randomBytes(16).toString('hex');
  const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview.css'));
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${webview.cspSource}`,
    "font-src 'none'",
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>AutomCode</title>
</head>
<body data-look="${appearance.look}" data-font="${appearance.font}">
<div id="app"></div>
<script nonce="${nonce}" crossorigin="anonymous" src="${script}"></script>
</body>
</html>`;
}
