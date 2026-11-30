using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;

internal static class InstallEngine
{
    internal const string Manifest = ".appsis-installed-files";
    internal const string AppFolderName = "appsis";
    internal const string AppExe = "appsis.exe";
    internal const string RemoveExe = "appsis-uninstall.exe";
    private const string Marker = "appsis-managed-installation";
    private const string ArchiveRoot = "appsis-win32-x64/";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\appsis";
    internal static string Version { get { return Assembly.GetExecutingAssembly().GetName().Version.ToString(3); } }

    internal static Stream Resource(string name)
    {
        var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (stream == null) throw new InvalidDataException("Отсутствует часть установщика.");
        return stream;
    }

    internal static string DefaultFolder()
    {
        using (var key = Registry.CurrentUser.OpenSubKey(UninstallKey))
        {
            var previous = key == null ? null : key.GetValue("InstallLocation") as string;
            if (!String.IsNullOrEmpty(previous) && File.Exists(Path.Combine(previous, Manifest))) return previous;
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), AppFolderName);
    }

    internal static bool IsProtectedInstallFolder(string folder)
    {
        return new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .Select(Environment.GetFolderPath)
            .Any(root => !String.IsNullOrEmpty(root) &&
                folder.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase));
    }

    internal static bool IsAdministrator()
    {
        using (var identity = WindowsIdentity.GetCurrent())
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    internal static long RequiredInstallBytes()
    {
        using (var payload = Resource("payload.zip"))
        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
        using (var uninstaller = Resource("uninstaller.exe"))
        {
            var files = archive.Entries.Where(entry => !entry.FullName.EndsWith("/", StringComparison.Ordinal)).ToArray();
            var inventory = files.Select(entry => entry.FullName.Substring(ArchiveRoot.Length)).Concat(new[] { Marker, RemoveExe });
            return files.Sum(entry => entry.Length) + uninstaller.Length +
                inventory.Sum(line => (long)Encoding.UTF8.GetByteCount(line + Environment.NewLine));
        }
    }

    internal static string FullFolder(string input)
    {
        var trimmed = input.Trim();
        if (String.IsNullOrWhiteSpace(trimmed) || !Path.IsPathRooted(trimmed) || trimmed.StartsWith(@"\\"))
            throw new IOException("Выберите папку на локальном диске.");
        var folder = Path.GetFullPath(trimmed).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (Path.GetDirectoryName(folder) == null || !Path.IsPathRooted(folder))
            throw new IOException("Выберите отдельную папку для appsis.");
        return folder;
    }

    internal static string ManagedPath(string folder, string relative)
    {
        var parts = relative.Split('/');
        if (parts.Any(part => part.Length == 0 || part == "." || part == ".." ||
            part.EndsWith(".") || part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
            throw new InvalidDataException("В установщике найден недопустимый путь.");
        var root = folder.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var target = Path.GetFullPath(Path.Combine(root, Path.Combine(parts)));
        if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Файл выходит за границы папки установки.");
        return target;
    }

    private static void CheckOrdinaryPath(string item)
    {
        if ((File.GetAttributes(item) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Папка установки содержит ссылку на другое расположение.");
    }

    private static void CheckPathComponents(string item)
    {
        for (var current = item; !String.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
        {
            if (File.Exists(current) || Directory.Exists(current)) CheckOrdinaryPath(current);
        }
    }

    internal static void RequireClosed(string folder)
    {
        var installedExecutable = Path.Combine(folder, AppExe);
        var running = Process.GetProcessesByName("appsis");
        try
        {
            foreach (var process in running)
            {
                string executable;
                try { executable = process.MainModule.FileName; }
                catch (InvalidOperationException) { continue; }
                catch (System.ComponentModel.Win32Exception) { continue; }
                if (String.Equals(executable, installedExecutable, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Закройте appsis и повторите. Это позволит сохранить рабочие данные перед заменой.");
            }
        }
        finally { foreach (var process in running) process.Dispose(); }
    }

    internal static HashSet<string> ReadManifest(string folder)
    {
        var path = Path.Combine(folder, Manifest);
        if (!File.Exists(path)) throw new IOException("В этой папке уже есть файлы. Выберите пустую папку для appsis.");
        CheckOrdinaryPath(path);
        var lines = File.ReadAllLines(path);
        if (lines.Length < 3 || lines[0] != Marker) throw new IOException("Не удалось проверить файлы установленного appsis.");
        var files = new HashSet<string>(lines.Skip(1), StringComparer.OrdinalIgnoreCase);
        foreach (var file in files) ManagedPath(folder, file);
        if (!files.Contains(AppExe) || !files.Contains(RemoveExe))
            throw new IOException("Не удалось проверить файлы установленного appsis.");
        return files;
    }

    private static void CheckReplaceable(string folder)
    {
        CheckPathComponents(folder);
        if (!Directory.Exists(folder) || !Directory.EnumerateFileSystemEntries(folder).Any()) return;
        var files = ReadManifest(folder);
        var prefix = folder + Path.DirectorySeparatorChar;
        var pending = new Stack<string>();
        pending.Push(folder);
        while (pending.Count > 0)
        {
            var current = pending.Pop();
            foreach (var path in Directory.EnumerateFileSystemEntries(current))
            {
                CheckOrdinaryPath(path);
                if (Directory.Exists(path))
                {
                    var directory = path.Substring(prefix.Length).Replace('\\', '/') + "/";
                    if (!files.Any(file => file.StartsWith(directory, StringComparison.OrdinalIgnoreCase)))
                        throw new IOException("В папке appsis есть дополнительные папки. Выберите другое место для установки.");
                    pending.Push(path);
                }
                else
                {
                    var relative = path.Substring(prefix.Length).Replace('\\', '/');
                    if (relative != Manifest && !files.Contains(relative))
                        throw new IOException("В папке appsis есть дополнительные файлы. Выберите другую папку для установки.");
                }
            }
        }
    }

    private static void DeleteScratch(string parent, string scratch)
    {
        var leaf = Path.GetFileName(scratch);
        if (!String.Equals(Path.GetDirectoryName(Path.GetFullPath(scratch)), parent, StringComparison.OrdinalIgnoreCase) ||
            !(leaf.StartsWith(".appsis-stage-", StringComparison.Ordinal) || leaf.StartsWith(".appsis-previous-", StringComparison.Ordinal)))
            throw new IOException("Не удалось проверить временную папку установки.");
        if (Directory.Exists(scratch)) { CheckOrdinaryPath(scratch); Directory.Delete(scratch, true); }
    }

    internal static void Install(string folder, CancellationToken stop, Action<int, string> report, Action committing)
    {
        WithFolderLock(folder, () => InstallLocked(folder, stop, report, committing));
    }

    private static void WithFolderLock(string folder, Action action)
    {
        string id;
        using (var sha = SHA256.Create())
            id = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(folder.ToUpperInvariant()))).Replace("-", "");
        using (var mutex = new Mutex(false, @"Local\appsis-install-" + id))
        {
            var taken = false;
            try
            {
                try { taken = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { taken = true; }
                if (!taken) throw new IOException("Для этой папки уже идёт установка или удаление appsis.");
                action();
            }
            finally { if (taken) mutex.ReleaseMutex(); }
        }
    }

    private static void InstallLocked(string folder, CancellationToken stop, Action<int, string> report, Action committing)
    {
        RequireClosed(folder);
        CheckReplaceable(folder);
        var parent = Path.GetDirectoryName(folder);
        Directory.CreateDirectory(parent);
        CheckPathComponents(parent);
        var stage = Path.Combine(parent, ".appsis-stage-" + Guid.NewGuid().ToString("N"));
        var previous = Path.Combine(parent, ".appsis-previous-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try
        {
            Extract(stage, stop, report);
            stop.ThrowIfCancellationRequested();
            RequireClosed(folder);
            CheckReplaceable(folder);
            stop.ThrowIfCancellationRequested();
            committing();
            report(99, "Завершение установки");
            if (Directory.Exists(folder)) Directory.Move(folder, previous);
            try { Directory.Move(stage, folder); }
            catch
            {
                if (Directory.Exists(previous) && !Directory.Exists(folder)) Directory.Move(previous, folder);
                throw;
            }
            try { DeleteScratch(parent, previous); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        finally { DeleteScratch(parent, stage); }
    }

    private static void Extract(string stage, CancellationToken stop, Action<int, string> report)
    {
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        using (var payload = Resource("payload.zip"))
        using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            var entries = archive.Entries.Where(item => !item.FullName.EndsWith("/", StringComparison.Ordinal)).ToList();
            var total = entries.Sum(entry => entry.Length);
            if (total <= 0) throw new InvalidDataException("Архив приложения пуст.");
            long copied = 0;
            var published = 0;
            var buffer = new byte[128 * 1024];
            foreach (var entry in entries)
            {
                stop.ThrowIfCancellationRequested();
                if (!entry.FullName.StartsWith(ArchiveRoot, StringComparison.Ordinal))
                    throw new InvalidDataException("Не удалось распознать содержимое архива appsis.");
                var relative = entry.FullName.Substring(ArchiveRoot.Length);
                if (relative == Manifest || relative == RemoveExe || !paths.Add(relative))
                    throw new InvalidDataException("В архиве повторяется имя файла установки.");
                var destination = ManagedPath(stage, relative);
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                using (var source = entry.Open())
                using (var target = new FileStream(destination, FileMode.CreateNew))
                {
                    int length;
                    while ((length = source.Read(buffer, 0, buffer.Length)) != 0)
                    {
                        stop.ThrowIfCancellationRequested();
                        target.Write(buffer, 0, length);
                        copied += length;
                        var percent = (int)(98 * copied / total);
                        if (percent <= published) continue;
                        published = percent;
                        report(percent, "Распаковка файлов");
                    }
                }
            }
            if (copied != total || !paths.Contains(AppExe) || !paths.Contains("resources/app.asar") ||
                !paths.Contains("resources/appsis-agent-host.exe"))
                throw new InvalidDataException("Пакет appsis неполный.");
        }
        using (var source = Resource("uninstaller.exe"))
        using (var target = new FileStream(Path.Combine(stage, RemoveExe), FileMode.CreateNew)) source.CopyTo(target);
        paths.Add(RemoveExe);
        File.WriteAllLines(Path.Combine(stage, Manifest), new[] { Marker }.Concat(paths.OrderBy(path => path, StringComparer.OrdinalIgnoreCase)));
    }

    private static string Shortcut()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "appsis.lnk");
    }

    private static string DesktopShortcut()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "appsis.lnk");
    }

    internal static void Register(string folder, bool desktopShortcut)
    {
        using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", "appsis");
            key.SetValue("DisplayVersion", Version);
            key.SetValue("Publisher", "appsis");
            key.SetValue("InstallLocation", folder);
            key.SetValue("DisplayIcon", Path.Combine(folder, AppExe));
            key.SetValue("UninstallString", "\"" + Path.Combine(folder, RemoveExe) + "\"");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        WriteShortcut(shell, Shortcut(), folder);
        if (desktopShortcut) WriteShortcut(shell, DesktopShortcut(), folder);
    }

    private static void WriteShortcut(dynamic shell, string path, string folder)
    {
        dynamic shortcut = shell.CreateShortcut(path);
        shortcut.TargetPath = Path.Combine(folder, AppExe);
        shortcut.WorkingDirectory = folder;
        shortcut.Save();
    }

    internal static void Remove(string folder)
    {
        WithFolderLock(folder, () => RemoveLocked(folder));
    }

    private static void RemoveLocked(string folder)
    {
        RequireClosed(folder);
        CheckPathComponents(folder);
        var paths = ReadManifest(folder).Select(path => ManagedPath(folder, path)).ToArray();
        foreach (var path in paths) CheckPathComponents(path);
        var subdirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in paths)
        {
            File.Delete(path);
            for (var dir = Path.GetDirectoryName(path); !String.Equals(dir, folder, StringComparison.OrdinalIgnoreCase);
                dir = Path.GetDirectoryName(dir)) subdirs.Add(dir);
        }
        File.Delete(Path.Combine(folder, Manifest));
        foreach (var dir in subdirs.OrderByDescending(path => path.Length).Concat(new[] { folder }))
            if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir);
    }

    internal static void Unregister(string folder)
    {
        bool wasRegistered;
        using (var key = Registry.CurrentUser.OpenSubKey(UninstallKey))
            wasRegistered = key != null && String.Equals(key.GetValue("InstallLocation") as string, folder, StringComparison.OrdinalIgnoreCase);
        if (!wasRegistered) return;
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
        File.Delete(Shortcut());
        var desktop = DesktopShortcut();
        if (!File.Exists(desktop)) return;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic shortcut = shell.CreateShortcut(desktop);
        if (String.Equals((string)shortcut.TargetPath, Path.Combine(folder, AppExe), StringComparison.OrdinalIgnoreCase))
            File.Delete(desktop);
    }
}
