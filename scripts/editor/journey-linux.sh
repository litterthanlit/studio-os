#!/usr/bin/env bash
# Run only the pinned public cases. The trusted test harness needs GitHub and
# npm. Neither the app's build process nor Chromium gets a network interface
# beyond isolated loopback, the Studio checkout, or the user's home directory.
set -euo pipefail

isolate=(/usr/bin/bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64
  --proc /proc --dev /dev --tmpfs /tmp --clearenv)

# The two wrappers are private symlinks to this script. test-build.ts only
# invokes the build wrapper after installation and before any app code runs.
case "${0##*/}" in
  build)
    [[ "$HOME" == /tmp/studio-next-*/sandbox* && "$PWD" == "$HOME"/project* ]]
    node=$1
    exec "${isolate[@]}" --ro-bind "$node" "$node" --bind "$HOME" "$HOME" --chdir "$PWD" \
      --setenv PATH "${node%/*}:/usr/bin:/bin" --setenv CI 1 --setenv NODE_ENV production \
      --setenv NEXT_TELEMETRY_DISABLED 1 --setenv HOME "$HOME" -- "$@"
    ;;
  browser)
    exec "${isolate[@]}" --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
      --setenv PATH /usr/bin:/bin --setenv HOME /tmp --setenv LANG C.UTF-8 --chdir /tmp \
      -- /usr/lib/chromium/chromium "$@"
    ;;
esac

if [[ $EUID == 0 || ! -x /usr/bin/bwrap || ! -x /usr/lib/chromium/chromium ]]; then
  echo "Use an unprivileged user on Debian with bubblewrap and Chromium installed." >&2
  exit 1
fi
if [[ $# == 0 ]]; then set -- --apps; fi
dir=$(mktemp -d /tmp/studio-journey-run.XXXXXXXX)
trap 'rm -rf -- "$dir"' EXIT
for wrapper in build browser; do ln -s "$(realpath "$0")" "$dir/$wrapper"; done
mkdir "$dir/home"
env -i HOME="$dir/home" LANG=C.UTF-8 PATH="$(dirname "$(command -v node)"):$(dirname "$(command -v npm)"):/usr/bin:/bin" \
  HTTPS_PROXY="${HTTPS_PROXY:-}" HTTP_PROXY="${HTTP_PROXY:-}" NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-}" \
  STUDIO_JOURNEY_REPOS="${STUDIO_JOURNEY_REPOS:-}" STUDIO_EDITOR_BUILD_WRAPPER="$dir/build" \
  PUPPETEER_EXECUTABLE_PATH="$dir/browser" node_modules/.bin/tsx --conditions=import scripts/editor/journey.ts "$@"
