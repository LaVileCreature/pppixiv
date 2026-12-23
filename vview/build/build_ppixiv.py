import argparse, base64, collections, mimetypes, json, os, random, re, sys, string, subprocess, tempfile
import urllib.parse
from . import util
from pathlib import Path
from pprint import pprint

# This builds a user script that imports each filename directly from the build
# tree.  This can be used during development: you can edit files and refresh a
# page without having to build the script or install it.

mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('text/scss', '.scss')
mimetypes.add_type('application/x-font-woff', '.woff')

def _root_path():
    return Path(os.getcwd())

class BuildError(Exception):
    pass

_git_tag = None
def get_git_tag():
    """
    Return the current git tag.
    """
    global _git_tag
    if _git_tag is not None:
        return _git_tag
        
    result = subprocess.run(['git', 'describe', '--tags', '--dirty', '--match=r*'], capture_output=True)
    _git_tag = result.stdout.strip().decode()

    # Work around TamperMonkey's broken attempts at parsing versions: it interprets a
    # standard git devel tag like "100-10" as "major version 100, minor version negative 10" and
    # fails to update.  Work around this by changing these tags from "r100-10-abcdef-dirty" to
    # "r100.10.abcdef.dirty".
    #
    # You should never parse version numbers as if the entire world uses the same versioning scheme
    # that you do.  It should only check if the version is different and update if it changes, without
    # trying to figure out if it's newer or older.  If the version is older you should update to it
    # anyway, since if a script author rolled back a script update, it was probably for a reason.
    #
    # This only affects development versions.  Release versions are just "r123", which it doesn't have
    # problems with.
    _git_tag = _git_tag.replace('-', '.')

    return _git_tag

def to_javascript_string(s):
    """
    Return s as a JavaScript string.
    """
    escaped = re.sub(r'''([`$\\])''', r'\\\1', s)

    # This is a hopefully temporary workaround for "Stay" to stop it from stripping our
    # comments by replacing "//" in source code strings with "/\\x2f":
    #
    # https://github.com/shenruisi/Stay/issues/60
    escaped = escaped.replace('//', '/\\x2f')
    return '`%s`' % escaped

class Build(object):
    # Source maps will point to here.  This isn't a real URL, it's just how files are listed in the
    # browser's developer tools.
    source_root = 'ppixiv:///web'

    @classmethod
    def build(cls):
        parser = argparse.ArgumentParser()
        parser.add_argument('--url', '-u', action='store', default=None, help='Location of the debug server for ppixiv-debug')
        args = parser.parse_args()

        print(f'Version: {get_git_tag()}')
        os.makedirs('output', exist_ok=True)

        # Before building, download dart-sass and esbuild if needed.  This lets the ppixiv
        # build work if vview isn't being used.
        Build._download_sass()
        Build._download_esbuild()

        build = cls()
        build.build_with_settings(debug_server_url=args.url)

    @classmethod
    def _download_sass(cls):
        """
        Download a dart-sass prebuilt into bin/dart-sass.
        """
        output_dir = _root_path() / 'bin' / 'dart-sass'
        util.download_sass(output_dir)

    @classmethod
    def _download_esbuild(cls):
        """
        Download an esbuild prebuilt into bin/esbuild.
        """
        output_dir = _root_path() / 'bin' / 'esbuild'
        util.download_esbuild(output_dir)

    def build_with_settings(self, *, debug_server_url=None):
        self.build_release()
        self.build_debug(debug_server_url)

    def build_release(self):
        """
        Build output/ppixiv-main.user.js, which is the whole script.
        """
        output_file = 'output/ppixiv-main.user.js'
        print('Building: %s' % output_file)

        data = self.build_output()
        with open(output_file, 'w+b') as f:
            f.write(data.encode('utf-8'))

    def build_debug(self, debug_server_url=None):
        if debug_server_url is None:
            debug_server_url = 'http://localhost:8235'

        output_file = 'output/ppixiv-debug.user.js'
        print('Building: %s' % output_file)

        result = self.build_header(version_name='testing', version_suffix='(testing)')
        result.append(f'// ==/UserScript==')

        # Add the loading code for debug builds, which just runs bootstrap_native.js.
        result.append('''
// Load and run the bootstrap script.  Note that we don't do this with @require, since TamperMonkey caches
// requires overly aggressively, ignoring server cache headers.  Use sync XHR so we don't allow the site
// to continue loading while we're setting up, to try to mimic the regular environment as closely as possible.
(() => {
    // If this is an iframe, don't do anything.
    if(window.top != window.self)
        return;

    let rootUrl = %(url)s;

    let bundleUrl = new URL("/vview/app-bundle.js", rootUrl);
    let xhr = new XMLHttpRequest();
    xhr.open("GET", bundleUrl, false);
    xhr.send();
    let bundle = xhr.response;

    if(xhr.status < 200 || xhr.status >= 400)
    {
        console.log("ppixiv: error loading app bundle");
        return;
    }

    xhr = new XMLHttpRequest();
    xhr.open("GET", `${rootUrl}/vview/startup/bootstrap.js`, false);
    xhr.send();
    let bootstrap = xhr.responseText;

    if(xhr.status < 200 || xhr.status >= 400)
    {
        console.log("ppixiv: error loading bootstrap.js");
        return;
    }

    let startup = eval(xhr.responseText);
    startup({bundle});
})();
        ''' % { 'url': json.dumps(debug_server_url) })

        lines = '\n'.join(result) + '\n'

        with open(output_file, 'w+t', encoding='utf-8', newline='\n') as f:
            f.write(lines)

    def get_resource_list(self):
        results = collections.OrderedDict()
        resource_path = Path('web/resources')
        files = list(resource_path.glob('**/*'))
        files.sort()
        for path in files:
            path = Path(path)
            name = path.relative_to(resource_path)
            results['resources/' + name.as_posix()] = path

        return results

    def _make_temp_path(self):
        """
        Create a reasonably unique filename for a temporary file.

        tempfile insists on creating the file and doesn't give us a way to simply generate
        a filename, which is what's needed when we're passing a filename to a subprocess.
        """
        fn = ''.join(random.choice(string.ascii_lowercase) for _ in range(10))
        return Path(tempfile.gettempdir()) / ('vview-' + fn)

    def get_build_timestamp(self):
        """
        Return the newest timestamp of any file in the web part of the source tree.

        This is treated as the timestamp for the output bundle and used for HTTP caching.
        """
        root = _root_path() / 'web'
        newest_mtime = 0
        for path in root.rglob('*'):
            try:
                if not path.is_file():
                    continue
            except OSError:
                # Windows links cause is_file() to throw an error for some reason.
                continue

            mtime = path.stat().st_mtime
            newest_mtime = max(mtime, newest_mtime)
        return int(newest_mtime)
        
    def build_css(self, path):
        # The file:/// path containing local source.  This is only used to find paths inside the source
        # map.  Don't put it in the output, since it can contain the name of the user building this.
        local_root_url = (_root_path() / 'web').as_uri()

        path = path.resolve()

        # The path to dart-sass:
        dart_path = _root_path() / 'bin' / 'dart-sass'
        dart_exe = dart_path / 'dart'
        sass = dart_path / 'sass.snapshot'

        output_css = self._make_temp_path().with_suffix('.css')
        output_map = output_css.with_suffix('.css.map')

        # Run dart-sass.  We have to output to temporary files instead of reading stdout,
        # since it doesn't give any way to output the CSS and source map separately that way.
        dart_args = [
            dart_exe, sass,
        ]

        try:
            result = subprocess.run(dart_args + [
                '--no-embed-source-map',
                str(path),
                str(output_css),
            ], capture_output=True)
        except FileNotFoundError as e:
            # If dart-sass doesn't exist in bin/dart-sass, it probably hasn't been downloaded.  Run
            # vview.build.build_vview first at least once to download it.
            raise Exception(f'dart-sass not found in {dart_path}') from None

        if result.returncode:
            # Errors from dart are printed to stderr, but errors from SASS itself go to
            # stdout.
            output = result.stderr.decode("utf-8").strip()
            if not output:
                output=result.stdout.decode("utf-8").strip()

            raise BuildError(f'Error building {path}: {output}')

        # Read the temporary files, then clean them up.
        with open(output_css, 'rt', encoding='utf-8') as f:
            data = f.read()

        with open(output_map, 'rt', encoding='utf-8') as f:
            source_map = f.read()

        output_css.unlink()
        output_map.unlink()

        # dart-sass doesn't let us tell it the source root.  They expect us to decode it and
        # fix it ourself.  It's pretty obnoxious to have to jump a bunch of hoops because they
        # couldn't be bothered to just let us pass in a URL and tell it where the top path is.
        #
        # We expect all CSS files to be inside the web/resources directory, eg:
        #
        # file:///c:/files/ppixiv/web/resources/main.scss
        #
        # Map these so they're relative to the root, and set sourceRoot to source_root.
        source_map = json.loads(source_map)
        expected_wrong_url = local_root_url
        if not expected_wrong_url.endswith('/'):
            expected_wrong_url += '/'

        def fix_url(url):
            # Resolve the path relative to the CSS file.
            url = str(urllib.parse.urljoin(output_css.as_uri(), url))

            # The path inside the map is relative to the CSS file, so is relative to 
            if not url.startswith(expected_wrong_url):
                raise Exception(f'Expected CSS source map URL {url} to be inside {expected_wrong_url}')
            return url[len(expected_wrong_url):]
        
        source_map['sources'] = [fix_url(url) for url in source_map['sources']]
        source_map['sourceRoot'] = self.source_root

        # Fix the filename, so it doesn't contain the temporary filename.
        source_map['file'] = Path(path).relative_to(_root_path()).as_posix()

        # Reserialize the source map.
        source_map = json.dumps(source_map, indent=0)

        # Compounding the above problem: if you tell it not to embed the source map, it appends
        # the sourceMappingURL, and there's no way to tell it not to, so we have to find it and
        # strip it off.
        lines = data.split('\n')
        assert lines[-2].startswith('/*# sourceMappingURL')
        assert lines[-1] == ''
        lines[-2:-1] = []
        data = '\n'.join(lines)

        # Embed our fixed source map.
        encoded_source_map = base64.b64encode(source_map.encode('utf-8')).decode('ascii')
        data += '/*# sourceMappingURL=data:application/json;base64,%s */' % encoded_source_map

        return data

    def build_header(self, *, version_name, version_suffix=None):
        result = []
        with open('web/vview/startup/header.js', 'rt', encoding='utf-8') as input_file:
            for line in input_file.readlines():
                line = line.strip()

                # Change the name of the testing script so it can be distinguished in the script dropdown.
                if line.startswith('// @name ') and version_suffix:
                    line += f' {version_suffix}'

                result.append(line)

        # Add @version.
        result.append('// @version     %s' % version_name)

        return result

    def get_release_version(self):
        version = get_git_tag()

        # Release tags look like "r100".  Remove the "r" from the @version.  If we don't
        # have a version, the git repo probably didn't pull tags.
        if not version.startswith('r'):
            print(f'Warning: version "{version}" derived from tag isn\'t a valid version string.  Using as-is.')
            return version

        version = version[1:]

        return version

    def build_all_css(self):
        """
        Compile all SCSS files in web/resources/css to output/css.

        Imports from web/resources/css are redirected to output/css by tsconfig.json.
        """
        root = _root_path()

        css_input_path = root / 'web/resources/css'
        css_output_path = root / 'output/intermediate/css'
        for path in css_input_path.rglob('*.scss'):
            css_text = self.build_css(path)
            css_output_path.mkdir(parents=True, exist_ok=True)
            css_output_file = css_output_path / path.name
            with css_output_file.open('wt', encoding='utf-8') as f:
                f.write(css_text)

    def build_resource_imports(self):
        """
        For esbuild to include resources, they need to be statically imported somewhere
        in the code, but our resources are loaded dynamically.  Generate a script that
        imports all files in web/resources and exports them as a dictionary.
        """
        # Find all resources.
        root = _root_path()
        resources_path = root / 'web/resources'
        resource_paths = {}
        for path in resources_path.rglob('*'):
            if not path.is_file():
                continue

            # Generate a name for this.  The particular name doesn't matter, since it
            # only appears in app-resources.js.
            relative_path = path.relative_to(resources_path)
            name = relative_path.as_posix()
            resource_id = name.replace('.', '_').replace('-', '_').replace('/', '_')
            resource_paths[resource_id] = '/resources/' + relative_path.as_posix()

        # Import each resource:
        script = []
        for resource_id, path in resource_paths.items():
            script.append(f"import {resource_id} from '{path}';")

        script.append('')

        # Return a dictionary of resources:
        script.append('export function getResources()')
        script.append('{')
        script.append('    return {')

        for resource_id, path in resource_paths.items():
            # The internal resource paths don't begin with a slash.
            path = path.lstrip('/')
            script.append(f"        {json.dumps(path)}: {resource_id},")

        script.append('    };')
        script.append('};')

        script = '\n'.join(script)

        output_path = root / 'output/intermediate/app-resources.js'
        with output_path.open('wt', encoding='utf-8') as f:
            f.write(script)

        return '\n'.join(script)

    def build_bundle(self, *, get_sourcemap=False):
        """
        Build the app bundle and source map.

        If get_sourcemap is true, return the contents of the source map, otherwise the
        bundle.  If both are needed we'll build twice, but esbuild is fast enough that
        it's not worth optimizing around this.
        """
        # Make sure generated CSS files are up to date.  esbuild will pull these in
        # via the tsconfig.json redirect.
        self.build_all_css()

        self.build_resource_imports()

        esbuild_path = _root_path() / 'bin' / 'esbuild/esbuild'
        output_file_js = self._make_temp_path()
        output_file_map = output_file_js.with_suffix('.map')
        try:
            result = subprocess.run([
                esbuild_path,
                'web/vview/app-startup.js',
                '--bundle',
                f'--outfile={output_file_js}',
                '--sourcemap',
                '--source-root=web',
                f'--define:VVIEW_VERSION={json.dumps(get_git_tag())}',
                '--sourcemap=external',
                '--log-level=error',
                '--charset=utf8',
                '--loader:.png=binary',
                '--loader:.woff=binary',
                '--loader:.html=text',
                '--loader:.svg=text',
                '--loader:.scss=text',
            ])

        except FileNotFoundError as e:
            # If dart-sass doesn't exist in bin/dart-sass, it probably hasn't been downloaded.  Run
            # vview.build.build_vview first at least once to download it.
            raise Exception(f'esbuild not found in {esbuild_path}') from None

        if result.returncode != 0:
            raise BuildError(f'Error building app bundle')
        
        result_file = output_file_map if get_sourcemap else output_file_js
        script = result_file.open('rt').read()
        return script

    def build_output(self):
        result = self.build_header(version_name=self.get_release_version())
        result.append(f'// ==/UserScript==')

        # Encapsulate the script.
        result.append('(function() {\n')

        result.append(f'// The script is packaged into a string so we can execute it outside of the')
        result.append(f'// userscript sandbox to avoid various problems with script managers.')

        # Add the main bundle.
        bundle = self.build_bundle()
        bundle = to_javascript_string(bundle)
        result.append(f'let bundle = {bundle};')

        # Add the bootstrap code directly.
        bootstrap = open('web/vview/startup/bootstrap.js', 'rt', encoding='utf-8').read()
        result.append(bootstrap)
        result.append('Bootstrap({bundle});\n')

        result.append('})();\n')

        return '\n'.join(result) + '\n'

if __name__=='__main__':
    Build().build()

