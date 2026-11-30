using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows.Forms;

internal static class Uninstall
{
    [STAThread]
    private static int Main(string[] arguments)
    {
        var quiet = arguments.Contains("--quiet");
        try
        {
            if (arguments.Length == 2 && arguments[0] == "--remove-files")
            {
                var protectedFolder = InstallEngine.FullFolder(arguments[1]);
                if (!InstallEngine.IsAdministrator() || !InstallEngine.IsProtectedInstallFolder(protectedFolder)) return 1;
                InstallEngine.Remove(protectedFolder);
                return 0;
            }
            if (arguments.Length >= 3 && arguments[0] == "--worker")
            {
                try
                {
                    using (var original = Process.GetProcessById(Int32.Parse(arguments[2])))
                        if (!original.WaitForExit(10000)) throw new IOException("Закройте окно удаления и повторите.");
                }
                catch (ArgumentException) { }
                var target = InstallEngine.FullFolder(arguments[1]);
                if (InstallEngine.IsProtectedInstallFolder(target) && !InstallEngine.IsAdministrator())
                {
                    var elevated = new ProcessStartInfo(Application.ExecutablePath, "--remove-files \"" + target + "\"")
                    {
                        UseShellExecute = true,
                        Verb = "runas",
                        WorkingDirectory = Environment.SystemDirectory
                    };
                    using (var image = File.OpenRead(Application.ExecutablePath))
                    using (var worker = Process.Start(elevated))
                    {
                        if (worker == null) throw new IOException("Не удалось открыть программу удаления.");
                        worker.WaitForExit();
                        if (worker.ExitCode != 0) throw new IOException("Не удалось удалить файлы appsis.");
                    }
                }
                else InstallEngine.Remove(target);
                InstallEngine.Unregister(target);
                if (!quiet) MessageBox.Show("appsis удалён. Проекты и настройки сохранены.", "appsis");
                return 0;
            }
            var executable = Application.ExecutablePath;
            var folder = InstallEngine.FullFolder(Path.GetDirectoryName(executable));
            InstallEngine.ReadManifest(folder);
            InstallEngine.RequireClosed(folder);
            if (!quiet && MessageBox.Show("Удалить appsis? Проекты и настройки сохранятся.", "appsis",
                MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 0;
            var helper = Path.Combine(Path.GetTempPath(), "appsis-uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(executable, helper);
            using (var current = Process.GetCurrentProcess())
                Process.Start(new ProcessStartInfo(helper, "--worker \"" + folder + "\" " + current.Id +
                    (quiet ? " --quiet" : "")) { UseShellExecute = false, WorkingDirectory = Path.GetTempPath() });
            return 0;
        }
        catch (Win32Exception error)
        {
            if (error.NativeErrorCode == 1223) return 2;
            if (!quiet) MessageBox.Show(error.Message, "Удаление appsis", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            else Console.Error.WriteLine(error.Message);
            return 1;
        }
        catch (Exception error)
        {
            if (!quiet) MessageBox.Show(error.Message, "Удаление appsis", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            else Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
