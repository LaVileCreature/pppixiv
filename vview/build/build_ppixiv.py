import base64, json, os, random, re, string, subprocess, tempfile
import urllib.parse
from . import util
from pathlib import Path

# This builds the user script, output/pppixiv.user.js.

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
        print(f'Version: {get_git_tag()}')
        os.makedirs('output', exist_ok=True)

        # Before building, download dart-sass and esbuild if needed.
        Build._download_sass()
        Build._download_esbuild()

        cls().build_release()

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

    def build_release(self):
        """
        Build output/pppixiv.user.js, which is the whole script, and output/pppixiv.meta.js, which only
        has its header.  Script managers download the header to check for updates.
        """
        header = self.build_header(version_name=self.get_release_version())
        self._write_output('output/pppixiv.user.js', self.build_output(header))
        self._write_output('output/pppixiv.meta.js', '\n'.join(header) + '\n')

    def _write_output(self, path, data):
        print('Building: %s' % path)
        with open(path, 'w+b') as f:
            f.write(data.encode('utf-8'))

    def _make_temp_path(self):
        """
        Create a reasonably unique filename for a temporary file.

        tempfile insists on creating the file and doesn't give us a way to simply generate
        a filename, which is what's needed when we're passing a filename to a subprocess.
        """
        fn = ''.join(random.choice(string.ascii_lowercase) for _ in range(10))
        return Path(tempfile.gettempdir()) / ('vview-' + fn)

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

    def build_header(self, *, version_name):
        """
        Return the lines of the user script's header.
        """
        result = []
        with open('web/vview/startup/header.js', 'rt', encoding='utf-8') as input_file:
            for line in input_file.readlines():
                result.append(line.strip())

        # Include the icon, so script managers don't need to download it from somewhere.
        icon = Path('web/resources/activate-icon.png').read_bytes()
        result.append('// @icon        data:image/png;base64,%s' % base64.b64encode(icon).decode('ascii'))

        # Add @version.
        result.append('// @version     %s' % version_name)
        result.append('// ==/UserScript==')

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

    def build_bundle(self):
        """
        Build and return the app bundle.
        """
        # Make sure generated CSS files are up to date.  esbuild will pull these in
        # via the tsconfig.json redirect.
        self.build_all_css()

        self.build_resource_imports()

        esbuild_path = _root_path() / 'bin' / 'esbuild/esbuild'
        output_file_js = self._make_temp_path()
        try:
            result = subprocess.run([
                esbuild_path,
                'web/vview/app-startup.js',
                '--bundle',
                f'--outfile={output_file_js}',
                f'--define:VVIEW_VERSION={json.dumps(get_git_tag())}',
                '--log-level=error',
                '--charset=utf8',
                '--loader:.png=binary',
                '--loader:.woff=binary',
                '--loader:.html=text',
                '--loader:.svg=text',
                '--loader:.scss=text',
            ])

        except FileNotFoundError as e:
            raise Exception(f'esbuild not found in {esbuild_path}') from None

        if result.returncode != 0:
            raise BuildError(f'Error building app bundle')
        
        script = output_file_js.read_text(encoding='utf-8')
        output_file_js.unlink()
        return script

    def build_license_comment(self):
        """
        Return a comment with the licenses of everything in the script.  esbuild removes the comments
        that have them in the source.
        """
        third_party = Path('docs/third-party.txt').read_text(encoding='utf-8')
        mit_license = Path('LICENSE').read_text(encoding='utf-8')
        text = f'''
The changes made in pppixiv are under the MIT license, which is at the end of this comment.  The
original ppixiv is in the public domain, except for the parts listed here.

{third_party}
{mit_license}'''
        assert '*/' not in text
        return f'/*{text}*/\n'

    def build_output(self, header):
        result = list(header)
        result.append(self.build_license_comment())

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

