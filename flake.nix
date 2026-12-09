{
  description = "Soap: a film of soapy water relaxed on a wire frame, coloured by its own thickness";

  # The revision every project in this organisation pins, so the binary cache and the browser
  # the golden tests drive are shared rather than drifting per repo.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/5e867b1db0f219e0e906574cca1175f421a87834";

  outputs =
    { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};

      # esbuild is not in nixpkgs, so the Node library the build imports comes from npm
      # against package-lock.json. importNpmLock needs no hash: the integrity fields in the
      # lock are the check.
      nodeModules = pkgs.importNpmLock.buildNodeModules {
        npmRoot = ./.;
        inherit (pkgs) nodejs;
      };

      checkEnv = {
        # The browser checks resolve Playwright from an absolute path, because ESM ignores
        # NODE_PATH.
        PLAYWRIGHT_ENTRY = "${pkgs.playwright}/index.js";
        PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
        # importNpmLock's output root holds `node_modules` itself, and it links the platform
        # binary esbuild's JS API spawns, so nothing downloads and the API and the binary
        # cannot disagree about a version.
        NODE_PATH = "${nodeModules}/node_modules";
      };

      # A generated fontconfig config naming exactly one font set, so the page resolves its
      # faces the same way here and on a runner. The page paints one word onto the canvas --
      # `pull`, beside the ring meant to be dragged -- and that word sits in the golden
      # frames, so "sans-serif" being a request for whatever the host feels like offering
      # would be enough to fail a check that has nothing to do with text.
      fontsConf = pkgs.writeText "soapfilm-fonts.conf" ''
        <?xml version="1.0"?>
        <!DOCTYPE fontconfig SYSTEM "fonts.dtd">
        <fontconfig>
          <dir>${pkgs.dejavu_fonts}/share/fonts/truetype</dir>
          <cachedir>/tmp/soapfilm-fontconfig-cache</cachedir>
          <match target="pattern">
            <test name="family"><string>sans-serif</string></test>
            <edit name="family" mode="prepend" binding="strong"><string>DejaVu Sans</string></edit>
          </match>
          <match target="pattern">
            <test name="family"><string>monospace</string></test>
            <edit name="family" mode="prepend" binding="strong"><string>DejaVu Sans Mono</string></edit>
          </match>
        </fontconfig>
      '';

      # Everything but the browser: the catenoid against its published area and profile, the
      # classical limit at which two rings lose the surface, drainage against a balance sheet,
      # and a byte-for-byte comparison of the committed index.html against a fresh build from
      # src/. index.html is in the fileset so that comparison runs here, which is what makes a
      # stale generated page a build failure rather than a preview that quietly shows
      # somebody else's film. There is no skip path: a layer that cannot run fails.
      tests = pkgs.runCommand "soapfilm-tests"
        {
          nativeBuildInputs = [ pkgs.nodejs ];
          src = pkgs.lib.fileset.toSource {
            root = ./.;
            fileset = pkgs.lib.fileset.unions [
              ./package.json
              ./package-lock.json
              ./src
              ./tests
              ./tools
              ./index.html
            ];
          };
        }
        ''
          set -euo pipefail
          cd $src
          NODE_PATH="${nodeModules}/node_modules" bash tools/check.sh
          touch $out
        '';
    in
    {
      packages.${system}.default = tests;
      checks.${system}.default = tests;

      devShells.${system}.default = pkgs.mkShellNoCC {
        packages = [
          pkgs.nodejs
          pkgs.playwright
          pkgs.playwright-driver.browsers
          pkgs.git
          pkgs.bash
        ];
        # Playwright's launch({env}) replaces rather than extends the parent environment, so
        # FONTCONFIG_FILE has to reach the browser through the shell that invokes it rather
        # than a wrapper inside a test.
        env = checkEnv // { FONTCONFIG_FILE = fontsConf; };
      };
    };
}
